// wps-office-cooperate (ppt) helper: drive WPS Presentation (WPP) over COM to read /
// edit / render a .pptx presentation live. Pure ASCII source (Chinese only ever
// travels inside JSON strings), C# 5 (compiled by the in-box csc.exe of .NET
// Framework 4.x), no third-party dependency.
//
//   WppHelper.exe <request.json> <response.json>
//
// The request is {"cmd":"...", ...}; the response is {"ok":true,"result":...} or
// {"ok":false,"error":{"code":"...","message":"..."}}. Files are read and written
// as UTF-8, so no console code page is involved.
//
// Limitations by design (same family as the excel side):
//  - external COM edits do NOT enter the presentation undo stack: snapshot before
//    big batches, verify with render/diff, never promise Ctrl+Z;
//  - render goes through the clipboard (Slide.Copy -> EnhancedMetafile -> PNG
//    written by THIS process, which stays plaintext on disk; Slide.Export is
//    unusable here because files written by wpp.exe are transparently encrypted).

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class Fail : Exception
{
    public readonly string Code;
    public Fail(string code, string message) : base(message) { Code = code; }
    public Fail(string code, string message, object detail) : base(message) { Code = code; Detail = detail; }
    public object Detail;
}

// ---------------------------------------------------------------- JSON

internal sealed class Json
{
    private readonly string s;
    private int i;

    private Json(string text) { s = text; }

    public static object Parse(string text)
    {
        if (text == null) throw new Fail("BAD_ARGS", "no request");
        Json p = new Json(text);
        p.Ws();
        object v = p.Value();
        p.Ws();
        if (p.i < p.s.Length) throw new Fail("BAD_ARGS", "trailing characters at " + p.i);
        return v;
    }

    private void Ws() { while (i < s.Length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++; }

    private object Value()
    {
        if (i >= s.Length) throw new Fail("BAD_ARGS", "unexpected end of JSON");
        char c = s[i];
        if (c == '{') return Obj();
        if (c == '[') return Arr();
        if (c == '"') return Str();
        if (c == 't') { Lit("true"); return true; }
        if (c == 'f') { Lit("false"); return false; }
        if (c == 'n') { Lit("null"); return null; }
        return Num();
    }

    private void Lit(string w)
    {
        if (i + w.Length > s.Length || s.Substring(i, w.Length) != w) throw new Fail("BAD_ARGS", "bad literal at " + i);
        i += w.Length;
    }

    private Dictionary<string, object> Obj()
    {
        Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        i++; Ws();
        if (i < s.Length && s[i] == '}') { i++; return d; }
        while (true)
        {
            Ws();
            if (i >= s.Length || s[i] != '"') throw new Fail("BAD_ARGS", "object key expected at " + i);
            string k = Str();
            Ws();
            if (i >= s.Length || s[i] != ':') throw new Fail("BAD_ARGS", "':' expected at " + i);
            i++;
            Ws();
            d[k] = Value();
            Ws();
            if (i >= s.Length) throw new Fail("BAD_ARGS", "unclosed object");
            if (s[i] == ',') { i++; continue; }
            if (s[i] == '}') { i++; return d; }
            throw new Fail("BAD_ARGS", "',' or '}' expected at " + i);
        }
    }

    private List<object> Arr()
    {
        List<object> list = new List<object>();
        i++; Ws();
        if (i < s.Length && s[i] == ']') { i++; return list; }
        while (true)
        {
            Ws();
            list.Add(Value());
            Ws();
            if (i >= s.Length) throw new Fail("BAD_ARGS", "unclosed array");
            if (s[i] == ',') { i++; continue; }
            if (s[i] == ']') { i++; return list; }
            throw new Fail("BAD_ARGS", "',' or ']' expected at " + i);
        }
    }

    private string Str()
    {
        StringBuilder sb = new StringBuilder();
        i++;
        while (true)
        {
            if (i >= s.Length) throw new Fail("BAD_ARGS", "unclosed string");
            char c = s[i++];
            if (c == '"') return sb.ToString();
            if (c != '\\') { sb.Append(c); continue; }
            if (i >= s.Length) throw new Fail("BAD_ARGS", "bad escape");
            char e = s[i++];
            if (e == 'n') sb.Append('\n');
            else if (e == 't') sb.Append('\t');
            else if (e == 'r') sb.Append('\r');
            else if (e == 'b') sb.Append('\b');
            else if (e == 'f') sb.Append('\f');
            else if (e == 'u')
            {
                if (i + 4 > s.Length) throw new Fail("BAD_ARGS", "bad \\u escape");
                sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                i += 4;
            }
            else if (e == '"' || e == '\\' || e == '/') sb.Append(e);
            // Unknown escapes used to be appended verbatim (the backslash dropped), so an unescaped
            // Windows path "C:\Users\A\Desktop\x.pptx" silently became "C:UsersADesktopx.pptx" and
            // open created a brand-new file at that garbage path (reported 2026-11-02). Fail loud.
            else throw new Fail("BAD_ARGS", "invalid JSON escape \\" + e + " in a string - a Windows path must escape its backslashes (C:\\\\dir\\\\file.pptx) or be produced by a JSON serializer");
        }
    }

    private object Num()
    {
        int start = i;
        while (i < s.Length && ("+-0123456789.eE".IndexOf(s[i]) >= 0)) i++;
        if (start == i) throw new Fail("BAD_ARGS", "unexpected character '" + s[start] + "' at " + start);
        string raw = s.Substring(start, i - start);
        if (raw.IndexOf('.') >= 0 || raw.IndexOf('e') >= 0 || raw.IndexOf('E') >= 0)
            return double.Parse(raw, CultureInfo.InvariantCulture);
        long l;
        if (long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out l)) return l;
        return double.Parse(raw, CultureInfo.InvariantCulture);
    }

    // ------------------------------------------------------------ writing

    public static string Write(object o)
    {
        StringBuilder sb = new StringBuilder();
        Write(sb, o);
        return sb.ToString();
    }

    private static void Write(StringBuilder sb, object o)
    {
        if (o == null) { sb.Append("null"); return; }
        if (o is string) { Quote(sb, (string)o); return; }
        if (o is bool) { sb.Append(((bool)o) ? "true" : "false"); return; }
        if (o is int) { sb.Append(((int)o).ToString(CultureInfo.InvariantCulture)); return; }
        if (o is long) { sb.Append(((long)o).ToString(CultureInfo.InvariantCulture)); return; }
        if (o is double) { sb.Append(((double)o).ToString("R", CultureInfo.InvariantCulture)); return; }
        IDictionary<string, object> map = o as IDictionary<string, object>;
        if (map != null)
        {
            sb.Append('{');
            bool first = true;
            foreach (KeyValuePair<string, object> kv in map)
            {
                if (!first) sb.Append(',');
                first = false;
                Quote(sb, kv.Key);
                sb.Append(':');
                Write(sb, kv.Value);
            }
            sb.Append('}');
            return;
        }
        IEnumerable seq = o as IEnumerable;
        if (seq != null)
        {
            sb.Append('[');
            bool first = true;
            foreach (object item in seq)
            {
                if (!first) sb.Append(',');
                first = false;
                Write(sb, item);
            }
            sb.Append(']');
            return;
        }
        Quote(sb, o.ToString());
    }

    private static void Quote(StringBuilder sb, string v)
    {
        sb.Append('"');
        foreach (char c in v)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }
}

internal sealed class Bag
{
    private readonly Dictionary<string, object> d;
    public Bag(object o)
    {
        d = o as Dictionary<string, object>;
        if (d == null) throw new Fail("BAD_ARGS", "the request must be a JSON object");
    }
    public bool Has(string k) { return d.ContainsKey(k) && d[k] != null; }
    public string Str(string k, string fallback)
    {
        if (!Has(k)) return fallback;
        object v = d[k];
        return v as string ?? Convert.ToString(v, CultureInfo.InvariantCulture);
    }
    public string Need(string k)
    {
        string v = Str(k, null);
        if (v == null || v.Trim().Length == 0) throw new Fail("BAD_ARGS", "\"" + k + "\" is required");
        return v;
    }
    public object Raw(string k)
    {
        return Has(k) ? d[k] : null;
    }
    public int Int(string k, int fallback)
    {
        if (!Has(k)) return fallback;
        object v = d[k];
        if (v is long) return (int)(long)v;
        if (v is double) return (int)(double)v;
        int n;
        if (int.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), out n)) return n;
        return fallback;
    }
    public double Dbl(string k, double fallback)
    {
        if (!Has(k)) return fallback;
        object v = d[k];
        if (v is long) return (long)v;
        if (v is double) return (double)v;
        double n;
        if (double.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out n)) return n;
        return fallback;
    }
    public bool Flag(string k, bool fallback)
    {
        if (!Has(k)) return fallback;
        object v = d[k];
        if (v is bool) return (bool)v;
        string s = Convert.ToString(v, CultureInfo.InvariantCulture);
        return "1".Equals(s) || "true".Equals(s, StringComparison.OrdinalIgnoreCase) || "yes".Equals(s, StringComparison.OrdinalIgnoreCase);
    }
    public List<object> List(string k)
    {
        if (!Has(k)) return new List<object>();
        List<object> l = d[k] as List<object>;
        if (l == null) throw new Fail("BAD_ARGS", "\"" + k + "\" must be an array");
        return l;
    }
    /// <summary>The raw dictionary, for commands that take an open-ended map of values
    /// (slide -Action reuse builds its text/picture swaps out of one).</summary>
    public Dictionary<string, object> Items() { return d; }
}

// ---------------------------------------------------------------- helper

internal static partial class Program
{
    private const string WPS_WPP = "KWPP.Application";

    private static dynamic _app;

    [STAThread]
    private static int Main(string[] args)
    {
        // v1.32: install the OLE message filter before any COM call, so a rejected call while the
        // user is typing or has a dialog open is retried for up to 6 s instead of failing at once
        // (helper/shared/MessageFilter.cs). One registration covers every command: all requests run
        // on this STA thread.
        MessageFilter.Register();
        Console.OutputEncoding = new UTF8Encoding(false);
        // Detached tray daemon mode: same binary, message-loop instead of a COM request.
        if (args != null && args.Length >= 2 && args[0] == "--tray") return TrayDaemon.Run(args[1]);
        // v1.15 resident mode: keep the COM application alive and serve request JSON over a named
        // pipe (same transport as the Word helper - see helper/shared/PipeServer.cs).
        if (args != null && args.Length >= 2 && args[0] == "--serve")
            return PipeServer.Run(args[1], "ppt", HandleRequest, OpenDocumentCount, ReleaseHints, DetachIdle);

        string requestPath = args != null && args.Length > 0 ? args[0] : null;
        string responsePath = args != null && args.Length > 1 ? args[1] : null;
        if (requestPath == null)
        {
            Console.Out.Write("{\"ok\":false,\"error\":{\"code\":\"BAD_ARGS\",\"message\":\"usage: WppHelper.exe <request.json> <response.json> | --serve <pipe> | --tray <state>\"}}");
            return 1;
        }
        string text = HandleRequest(File.ReadAllText(requestPath, Encoding.UTF8));
        if (responsePath != null) File.WriteAllText(responsePath, text, new UTF8Encoding(false));
        else Console.Out.Write(text);
        return 0;
    }

    /// <summary>Set by "daemon-stop": the resident loop exits after answering that request.</summary>
    private static bool _daemonStop;

    /// <summary>Extra key/values a pre-flight check wants to report with the current response
    /// (e.g. "the file had been saved with the badge - it was repaired"). Reset per request.</summary>
    private static Dictionary<string, object> _requestNotes;

    private static void BeginRequest()
    {
        _requestNotes = null;
    }

    private static void Note(string key, object value)
    {
        if (_requestNotes == null) _requestNotes = new Dictionary<string, object>();
        _requestNotes[key] = value;
    }

    private static void AttachNotes(object result)
    {
        if (_requestNotes == null || _requestNotes.Count == 0) return;
        Dictionary<string, object> rd = result as Dictionary<string, object>;
        if (rd == null) return;
        foreach (KeyValuePair<string, object> kv in _requestNotes) rd[kv.Key] = kv.Value;
    }

    /// <summary>Open documents in this automation instance (the daemon's exit rule).</summary>
    private static int OpenDocumentCount()
    {
        try
        {
            if (_daemonStop) return 0;
            // v1.38: the loop detaches COM between requests, so re-attach to count. -1 = 'unknown'
            // (COM busy): a transient failure must not look like 'the user closed everything'.
            dynamic app = _app;
            if (app == null)
            {
                try { app = App(false, false); } catch (Exception) { return -1; }
                if (app == null) return 0;   // WPS is gone: nothing left open
            }
            return (int)app.Presentations.Count;
        }
        catch (Exception) { return -1; }
    }

    /// <summary>
    /// v1.38: called by the resident loop after every served request. Drops the COM reference so
    /// WPS can quit/close without a live automation client blocking its teardown (the user's
    /// "closing the file takes 10+ s and leaves a blank window" report). The next request
    /// re-attaches through App().
    /// </summary>
    private static void DetachIdle()
    {
        dynamic app = _app;
        _app = null;
        if (app == null) return;
        try { Marshal.ReleaseComObject(app); } catch (Exception) { }
        app = null;
        GC.Collect();
        GC.WaitForPendingFinalizers();
        HintLease.Trace("ppt", "detached idle (v1.38)");
    }
    /// <summary>One request JSON in, one response JSON out (shared by one-shot and resident modes).</summary>
    private static string HandleRequest(string requestJson)
    {
        object response;
        try
        {
            BeginRequest();
            Bag bag = new Bag(Json.Parse(requestJson));
            string cmd = bag.Str("cmd", "").Trim().ToLowerInvariant();
            if (cmd.Length == 0) throw new Fail("BAD_ARGS", "\"cmd\" is required");
            if (cmd != "open" && cmd != "hint" && cmd != "finish" && cmd != "close")
            {
                // v1.36: repair the hidden-window state WPS can leave behind (below) before the
                // takeover mark, so the mark and the repair land in the same request.
                HealWindow();
                EnsureTitleMarker(bag);
                EnsureSlideMarkIntegrity(bag);
            }
            object result = Dispatch(cmd, bag);
            // `open` skips the pre-flight check above (the deck is not open yet) - do it now
            if (cmd == "open") EnsureSlideMarkIntegrity(bag);
            AttachNotes(result);
            response = Ok(cmd, result);
        }
        catch (Fail f)
        {
            response = Err(f.Code, f.Message);
        }
        catch (COMException e)
        {
            string msg = Clean(e.Message);
            bool busy = e.HResult == unchecked((int)0x8001010A)   // RPC_E_SERVERCALL_RETRYFLT
                || e.HResult == unchecked((int)0x80010001)        // RPC_E_CALL_REJECTED
                || e.HResult == unchecked((int)0x800AC472)        // the app is busy (a dialog, a repaint)
                || msg.IndexOf("busy", StringComparison.OrdinalIgnoreCase) >= 0
                || msg.IndexOf("dialog", StringComparison.OrdinalIgnoreCase) >= 0
                || msg.IndexOf("\u5fd9", StringComparison.Ordinal) >= 0            // busy, in Chinese
                || msg.IndexOf("\u5bf9\u8bdd\u6846", StringComparison.Ordinal) >= 0; // dialog, in Chinese
            response = Err(busy ? "BUSY" : "COM_ERROR", msg + " (0x" + e.HResult.ToString("X8", CultureInfo.InvariantCulture) + ")");
            if (!busy) { try { _app = null; } catch (Exception) { } }
        }
        catch (Exception e)
        {
            response = Err("INTERNAL", e.GetType().Name + ": " + Clean(e.Message));
        }

        return Json.Write(response);
    }

    /// <summary>Liveness probe for the resident daemon: no COM, returns at once.</summary>
    private static object Ping()
    {
        Dictionary<string, object> d = new Dictionary<string, object>();
        d["pong"] = true;
        try { d["pid"] = Process.GetCurrentProcess().Id; } catch (Exception) { }
        d["serving"] = _app != null;
        return d;
    }

    private static Dictionary<string, object> Ok(string cmd, object result)
    {
        Dictionary<string, object> d = new Dictionary<string, object>();
        d["ok"] = true;
        d["cmd"] = cmd;
        d["result"] = result;
        return d;
    }

    private static Dictionary<string, object> Err(string code, string message)
    {
        Dictionary<string, object> err = new Dictionary<string, object>();
        err["code"] = code;
        err["message"] = message ?? "";
        Dictionary<string, object> d = new Dictionary<string, object>();
        d["ok"] = false;
        d["error"] = err;
        return d;
    }

    private static object Dispatch(string cmd, Bag a)
    {
        switch (cmd)
        {
            case "ping": return Ping();
            case "daemon-stop": _daemonStop = true; return new Dictionary<string, object> { { "stopped", true } };
            case "doctor": return Doctor(a);
            case "status": return Status(a);
            case "open": return OpenPres(a);
            case "read": return ReadPres(a);
            case "search": return SearchPres(a);
            case "replace": return ReplaceCmd(a);
            case "selection": return SelectionCmd(a);
            case "slide": return SlideCmd(a);
            case "split": return SplitCmd(a);
            case "merge": return MergeCmd(a);
            case "text": return TextCmd(a);
            case "textbox": return TextboxCmd(a);
            case "image": return ImageCmd(a);
            case "picture": return PictureCmd(a);
            case "comment": return CommentCmd(a);
            case "export": return ExportCmd(a);
            case "table": return TableCmd(a);
            case "chart": return ChartCmd(a);
            case "shape": return ShapeCmd(a);
            case "format": return FormatCmd(a);
            case "font": return FontCmd(a);
            case "notes": return NotesCmd(a);
            case "theme": return ThemeCmd(a);
            case "master": return MasterCmd(a);
            case "audit": return AuditCmd(a);
            case "check": return CheckCmd(a);
            case "outline": return OutlineCmd(a);
            case "align": return AlignCmd(a);
            case "zorder": return ZorderCmd(a);
            case "restore": return RestoreCmd(a);
            case "view": return ViewCmd(a);
            case "render": return RenderPres(a);
            case "snapshot": return SnapshotPres(a);
            case "diff": return DiffPres(a);
            case "save": return SavePres(a);
            case "close": return ClosePres(a);
            case "quit": return QuitAll(a);
            case "hint": return HintCmd(a);
            case "finish": return FinishCmd(a);
            // v1.29 layout studio (see Studio.cs)
            case "crop": return CropCmd(a);
            case "smartart": return SmartArtCmd(a);
            case "connect": return ConnectCmd(a);
            case "bg": return BgCmd(a);
            case "anim": return AnimCmd(a);
            default: throw new Fail("BAD_ARGS", "unknown cmd \"" + cmd + "\"; use doctor|status|open|read|search|replace|selection|slide|split|merge|text|textbox|image|picture|comment|export|table|chart|shape|format|font|theme|master|audit|check|outline|align|zorder|notes|view|render|snapshot|diff|restore|save|close|quit|finish|hint|crop|smartart|connect|bg|anim");
        }
    }

    // ------------------------------------------------------------ plumbing

    private static string Clean(string s)
    {
        if (s == null) return "";
        return s.Replace("\r", " ").Replace("\n", " ").Trim();
    }

    private static object TryGet(Func<object> f, object fallback)
    {
        try { return f(); }
        catch (Exception) { return fallback; }
    }

    /// <summary>WPS answers RPC_E_CALL_REJECTED while it is busy (a dialog, a repaint, a
    /// just-created window). Retrying briefly is what a human would do, and it turns a
    /// mysterious failure into a slightly slower success.</summary>
    private static T ComRetry<T>(Func<T> action)
    {
        Exception last = null;
        for (int attempt = 0; attempt < 5; attempt++)
        {
            try { return action(); }
            catch (COMException e)
            {
                last = e;
                bool busy = e.HResult == unchecked((int)0x80010001) || e.HResult == unchecked((int)0x8001010A)
                    || e.HResult == unchecked((int)0x800AC472);
                if (!busy) throw;
            }
            Thread.Sleep(400 + attempt * 300);
        }
        throw last;
    }

    private static bool Installed(string progId)
    {
        try { return Type.GetTypeFromProgID(progId, false) != null; }
        catch (Exception) { return false; }
    }

    private static dynamic Running(string progId)
    {
        try { return Marshal.GetActiveObject(progId); }
        catch (Exception) { return null; }
    }

    /// <summary>
    /// v1.36: is the cached COM object still worth using? A cached Application survives the app it
    /// points at (the user closed WPS, WPS crashed on close, or its frame was replaced).
    /// Presentations.Count is the cheapest liveness probe. Only "the object is gone" HRESULTs
    /// invalidate the cache: busy/rejected calls are transient and must NOT drop a healthy app.
    /// </summary>
    private static bool StillAlive(dynamic app)
    {
        try { int n = (int)app.Presentations.Count; return true; }
        catch (COMException e)
        {
            int hr = e.HResult;
            return !(hr == unchecked((int)0x80010108)    // RPC_E_DISCONNECTED
                  || hr == unchecked((int)0x800401FD)    // CO_E_OBJNOTCONNECTED
                  || hr == unchecked((int)0x800706BA)    // RPC server unavailable
                  || hr == unchecked((int)0x800401E3));  // MK_E_UNAVAILABLE / empty object
        }
        catch (Exception) { return true; }
    }

    private static dynamic App(bool create, bool visible)
    {
        if (_app != null)
        {
            if (StillAlive(_app)) return _app;
            _app = null;   // detached or died underneath us: re-attach below
        }
        dynamic found = Running(WPS_WPP);
        if (found != null) { _app = found; return _app; }
        if (!create) return null;
        if (!Installed(WPS_WPP))
            throw new Fail("NO_APP", "WPS Presentation (KWPP.Application) is not installed on this computer.");
        try { _app = Activator.CreateInstance(Type.GetTypeFromProgID(WPS_WPP, true)); }
        catch (Exception e) { throw new Fail("NO_APP", "Could not start WPS Presentation: " + Clean(e.Message)); }
        try { _app.Visible = visible; } catch (Exception) { }
        return _app;
    }

    private static string FullPathOf(string path)
    {
        try { return Path.GetFullPath(path); }
        catch (Exception) { return path; }
    }

    private static int ProcessCount(string name)
    {
        try { return Process.GetProcessesByName(name).Length; }
        catch (Exception) { return 0; }
    }

    private static dynamic FindOpen(string fullPath)
    {
        dynamic app = App(false, false);
        if (app == null) return null;
        int n = 0;
        try { n = (int)app.Presentations.Count; }
        catch (Exception) { return null; }
        string want = fullPath.ToLowerInvariant();
        for (int k = 1; k <= n; k++)
        {
            dynamic p = null;
            try { p = app.Presentations.Item(k); }
            catch (Exception) { continue; }
            string full = null;
            try { full = (string)p.FullName; }
            catch (Exception) { }
            if (full != null && full.ToLowerInvariant() == want) return p;
        }
        return null;
    }

    private static dynamic RequirePres(Bag a, bool allowExisting)
    {
        return RequirePres(a, allowExisting, false);
    }

    /// <summary>reopen=true is the `open` command: an explicit open must be able to
    /// bring back a deck the helper remembered and the user closed afterwards (the
    /// DOC_CLOSED guard exists to stop *silent* re-creation in the middle of a batch,
    /// not to block a deliberate reopen). A presentation path that does not exist is
    /// never created here: only `open -Create` may create a new deck.</summary>
    private static dynamic RequirePres(Bag a, bool allowExisting, bool reopen)
    {
        string path = a.Need("doc");
        string full = FullPathOf(path);
        dynamic p = FindOpen(full);
        if (p != null) { MarkerSet(full); return p; }
        if (!reopen && MarkerHas(full))
            throw new Fail("DOC_CLOSED",
                "The presentation " + full + " was attached by this skill earlier but is no longer open"
                + " - it was probably closed by the user just now (any unsaved changes were lost with it)."
                + " Do not keep working silently: if the user wants to continue, reopen it explicitly with open -Doc.");
        if (!allowExisting)
            throw new Fail("NOT_OPEN", "The presentation is not open in WPS Presentation: " + full + ". Call open first.");
        if (!File.Exists(full))
            throw new Fail("NOT_FOUND", "The presentation does not exist: " + full
                + ". Nothing was created. If (and only if) the user asked for a NEW deck, call open -Doc with -Create;"
                + " otherwise check the path with status.");
        dynamic opened = OpenPath(full, a.Flag("show", true), a.Flag("readOnly", false), false);
        MarkerSet(full);
        return opened;
    }

    // ------------------------------------------------------------ attachment marker

    private static string MarkerPath()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "wps-office-cooperate", "ppt-attached.json");
    }

    private static Dictionary<string, object> MarkerLoad()
    {
        try
        {
            Dictionary<string, object> d = Json.Parse(File.ReadAllText(MarkerPath(), Encoding.UTF8)) as Dictionary<string, object>;
            if (d != null) return d;
        }
        catch (Exception) { }
        return new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
    }

    private static void MarkerSave(Dictionary<string, object> m)
    {
        IDisposable g = WocLocks.State(5000);
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(MarkerPath()));
            string tmp = MarkerPath() + ".tmp";
            File.WriteAllText(tmp, Json.Write(m), new UTF8Encoding(false));
            File.Copy(tmp, MarkerPath(), true);
            try { File.Delete(tmp); } catch (Exception) { }
        }
        catch (Exception) { }
        finally { if (g != null) g.Dispose(); }
    }

    private static void MarkerSet(string full)
    {
        IDisposable g = WocLocks.State(5000);
        try
        {
            Dictionary<string, object> m = MarkerLoad();
            m[full.ToLowerInvariant()] = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
            MarkerSave(m);
        }
        finally { if (g != null) g.Dispose(); }
    }

    private static bool MarkerHas(string full)
    {
        return MarkerLoad().ContainsKey(full.ToLowerInvariant());
    }

    private static void MarkerRemove(string full)
    {
        IDisposable g = WocLocks.State(5000);
        try
        {
            Dictionary<string, object> m = MarkerLoad();
            if (m.Remove(full.ToLowerInvariant())) MarkerSave(m);
        }
        finally { if (g != null) g.Dispose(); }
    }

    private static dynamic OpenPath(string full, bool show, bool readOnly, bool allowCreate)
    {
        dynamic app;
        dynamic p;
        if (!File.Exists(full))
        {
            if (!allowCreate)
                throw new Fail("NOT_FOUND", "The presentation does not exist: " + full
                    + ". Nothing was created; pass -Create only when the user asked for a NEW deck.");
            if (readOnly)
                throw new Fail("BAD_ARGS", "open -Create cannot be combined with -ReadOnly");
            if (Directory.Exists(full))
                throw new Fail("BAD_ARGS", "The path is a directory, not a presentation file: " + full);
            // Explicit -Create is the only path that makes a new presentation. Re-check inside
            // the helper immediately before creating so a file that appeared after any wrapper
            // check is never overwritten or taken over.
            app = App(true, show);
            try { p = ComRetry(() => app.Presentations.Add(show ? -1 : 0)); }
            catch (Exception e) { throw new Fail("COM_ERROR", "could not create a new presentation: " + Clean(e.Message)); }
            try
            {
                if (File.Exists(full))
                    throw new Fail("FILE_EXISTS", "The file appeared before it could be created: " + full + " - refusing to overwrite it.");
                if (Directory.Exists(full))
                    throw new Fail("BAD_ARGS", "The path is a directory, not a presentation file: " + full);
                Directory.CreateDirectory(Path.GetDirectoryName(full));
                ComRetry(() => { p.SaveAs(full, 24); return 0; }); // ppSaveAsOpenXMLPresentation
            }
            catch (Fail)
            {
                try { p.Close(); } catch (Exception) { }
                throw;
            }
            catch (Exception e)
            {
                try { p.Close(); } catch (Exception) { }
                throw new Fail("COM_ERROR", "created the deck but could not save it to " + full + ": " + Clean(e.Message));
            }
            return p;
        }
        if (allowCreate)
            throw new Fail("FILE_EXISTS", "The file already exists: " + full
                + " - -Create refuses to overwrite or take over an existing presentation. Omit -Create to open it.");
        app = App(true, show);
        try { p = app.Presentations.Open(full, readOnly ? -1 : 0, 0, show ? -1 : 0); }
        catch (COMException e)
        {
            string msg = Clean(e.Message);
            if (msg.IndexOf("read-only", StringComparison.OrdinalIgnoreCase) >= 0 || msg.IndexOf("read only", StringComparison.OrdinalIgnoreCase) >= 0)
                p = app.Presentations.Open(full, -1, 0, show ? -1 : 0);
            else throw;
        }
        return p;
    }

    // ------------------------------------------------------------ slides / shapes access

    private static dynamic SlideAt(dynamic pres, int index)
    {
        int n = 0;
        try { n = (int)pres.Slides.Count; }
        catch (Exception) { }
        if (index < 1 || index > n)
            throw new Fail("BAD_ARGS", "slide index " + index + " is out of range (1.." + Math.Max(n, 1) + "). Read the deck again if slides were added or deleted.");
        return pres.Slides.Item(index);
    }

    private static string ShapeText(dynamic sh)
    {
        try
        {
            if ((int)sh.HasTextFrame != 0)
            {
                try { if ((int)sh.TextFrame.HasText == 0) return ""; }
                catch (Exception) { }
                return (string)sh.TextFrame.TextRange.Text;
            }
        }
        catch (Exception) { }
        return "";
    }

    /// <summary>True for the agent's own takeover badge (the pill stamped on every slide while a
    /// takeover is active). Internal: read / search / snapshot / audit must never report it as deck
    /// content, otherwise the badge shows up as a "text change" or a "font too small" issue.</summary>
    private static bool IsTakeoverMark(string name)
    {
        return string.Equals(name, MarkShapeName, StringComparison.Ordinal);
    }

    /// <summary>Placeholder type of a shape, or 0 when it is not a placeholder.
    /// WPS 12.1 returns an unusable Shape.IsPlaceholder through late binding (the value cannot be
    /// cast to int, so every "if (sh.IsPlaceholder)" test silently failed and title/body/notes
    /// placeholders were invisible), so ask PlaceholderFormat.Type instead: it reports 1/2/3/4/9/13
    /// for placeholders and throws or yields nothing for plain shapes.</summary>
    internal static int PlaceholderTypeOf(dynamic sh)
    {
        try { return Convert.ToInt32(TryGet(() => (object)sh.PlaceholderFormat.Type, (object)0), CultureInfo.InvariantCulture); }
        catch (Exception) { return 0; }
    }

    private static object ShapeInfo(dynamic sh, int i, int textLimit)
    {
        Dictionary<string, object> d = new Dictionary<string, object>();
        d["i"] = i;
        d["name"] = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
        d["type"] = Convert.ToString(TryGet(() => (object)((int)sh.Type).ToString(CultureInfo.InvariantCulture), "?"), CultureInfo.InvariantCulture);
        int phType = PlaceholderTypeOf(sh);
        d["ph"] = phType != 0 ? (phType == 1 ? "title" : phType == 2 ? "body" : Convert.ToString(phType, CultureInfo.InvariantCulture)) : null;
        d["l"] = Convert.ToString(TryGet(() => (object)Math.Round(Convert.ToDouble(sh.Left, CultureInfo.InvariantCulture), 1), 0), CultureInfo.InvariantCulture);
        d["t"] = Convert.ToString(TryGet(() => (object)Math.Round(Convert.ToDouble(sh.Top, CultureInfo.InvariantCulture), 1), 0), CultureInfo.InvariantCulture);
        d["w"] = Convert.ToString(TryGet(() => (object)Math.Round(Convert.ToDouble(sh.Width, CultureInfo.InvariantCulture), 1), 0), CultureInfo.InvariantCulture);
        d["h"] = Convert.ToString(TryGet(() => (object)Math.Round(Convert.ToDouble(sh.Height, CultureInfo.InvariantCulture), 1), 0), CultureInfo.InvariantCulture);
        string text = ShapeText(sh);
        if (text.Length > textLimit) text = text.Substring(0, textLimit) + "...";
        d["text"] = text.Replace("\r", "\n");
        // v1.40: one read now answers "what colour / what font is this shape", so a caller no
        // longer has to unpack the pptx or sample pixels to verify styling.
        object fillRgb = null;
        try
        {
            if ((int)sh.Fill.Visible != 0) fillRgb = TryGet(() => (object)sh.Fill.ForeColor.RGB, null);
        }
        catch (Exception) { fillRgb = null; }
        d["fill"] = fillRgb == null ? null : DeckTheme.Hex(Convert.ToInt32(fillRgb, CultureInfo.InvariantCulture));
        if (text.Length > 0)
        {
            // v1.41: report both faces and never hand back an empty string - a shape whose Chinese
            // face was reset had font:"" and looked like "the font was dropped".
            string farEast = Convert.ToString(TryGet(() => (object)sh.TextFrame.TextRange.Font.NameFarEast, ""), CultureInfo.InvariantCulture);
            string latin = Convert.ToString(TryGet(() => (object)sh.TextFrame.TextRange.Font.Name, ""), CultureInfo.InvariantCulture);
            d["font"] = farEast.Length > 0 ? farEast : latin;
            d["fontFarEast"] = farEast;
            d["fontLatin"] = latin;
            double fs = Convert.ToDouble(TryGet(() => (object)sh.TextFrame.TextRange.Font.Size, (object)0.0), CultureInfo.InvariantCulture);
            d["size"] = fs > 0 && fs < 4000 ? (object)Math.Round(fs, 1) : null;
            // v1.42: the text colour, so "did my recolour land?" is answered by one read instead of
            // a render look. A mixed-range shape reports the first run (like size does).
            object textRgb = TryGet(() => (object)sh.TextFrame.TextRange.Font.Color.RGB, null);
            d["textColor"] = textRgb == null ? null : DeckTheme.Hex(Convert.ToInt32(textRgb, CultureInfo.InvariantCulture));
            int bold = -2;   // msoTriStateMixed: the shape's runs disagree
            try { bold = Convert.ToInt32(sh.TextFrame.TextRange.Font.Bold, CultureInfo.InvariantCulture); }
            catch (Exception) { bold = -2; }
            d["bold"] = bold == -1 ? true : (bold == 0 ? false : (object)null);
        }
        return d;
    }

    /// <summary>Resolve a shape on a slide: by name (JSON "shape"), by 1-based index, or "title"/"body" placeholder.</summary>
    private static dynamic ResolveShape(dynamic slide, Bag a, string shapeKey, string idxKey, bool need)
    {
        string name = a.Str(shapeKey, null);
        int idx = a.Int(idxKey, 0);
        int count = 0;
        try { count = (int)slide.Shapes.Count; }
        catch (Exception) { }
        if (name != null)
        {
            string want = name.Trim();
            for (int k = 1; k <= count; k++)
            {
                dynamic sh = null;
                try { sh = slide.Shapes.Item(k); }
                catch (Exception) { continue; }
                string n = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (string.Equals(n, want, StringComparison.OrdinalIgnoreCase)) return sh;
            }
            if (need) throw new Fail("BAD_ARGS", "no shape named \"" + want + "\" on that slide; read the slide to see shape names");
            return null;
        }
        if (idx > 0)
        {
            if (idx > count) throw new Fail("BAD_ARGS", "shape index " + idx + " out of range (1.." + Math.Max(count, 1) + ")");
            return slide.Shapes.Item(idx);
        }
        // default: title placeholder, else first text shape
        for (int k = 1; k <= count; k++)
        {
            dynamic sh = slide.Shapes.Item(k);
            if (PlaceholderTypeOf(sh) == 1) return sh;
        }
        for (int k = 1; k <= count; k++)
        {
            dynamic sh = slide.Shapes.Item(k);
            if (ShapeText(sh).Length > 0) return sh;
        }
        if (need) throw new Fail("BAD_ARGS", "no text shape found on that slide; pass -Shape <name> or create one with textbox");
        return null;
    }

    // ------------------------------------------------------------ theme
    // A deck keeps its own theme (colours / fonts / footer) between commands: every
    // command is a fresh helper process, so the theme lives in a small JSON file keyed
    // by the deck path rather than in memory.

    private sealed class DeckTheme
    {
        public int Primary = ColorOf("#1F4E79", 0);          // 主色：水利深蓝
        public int Accent = ColorOf("#C99700", 0);           // 强调色：金
        public int Accent2 = ColorOf("#2E75B6", 0);          // second accent (v1.31: two-tone contrast)
        public int Title = ColorOf("#1F4E79", 0);            // 标题色
        public int Text = ColorOf("#333333", 0);             // 正文色
        public int Muted = ColorOf("#808080", 0);            // 页脚/次要
        public int Surface = ColorOf("#F2F5F9", 0);          // card ground (v1.31)
        public int White = ColorOf("#FFFFFF", 0);
        public string Font = "\u5fae\u8f6f\u96c5\u9ed1";         // 微软雅黑
        public string TitleFont = "\u5fae\u8f6f\u96c5\u9ed1";
        public string Footer = "";
        public bool PageNumber = true;
        public bool SkipFooterOnCover = true;
        // v1.31 tokens: card ground + corner radius, and which of the four section looks the
        // section preset uses.  HasCardFill stays false until a theme file names cardFill, so
        // "default = surface" keeps working when surface itself is overridden later.
        public int CardFill = 0;
        public bool HasCardFill = false;
        public double CardRadius = 12;
        public string SectionStyle = "";

        public static DeckTheme Load(dynamic pres)
        {
            string source;
            return LoadWithSource(pres, out source);
        }

        /// <summary>Read the theme: the local theme file first (it is the writable copy), then
        /// the copy stored in the deck's own Tags (v1.32), then the built-in defaults.
        /// <paramref name="source"/> says which one answered, so a command can report it.</summary>
        public static DeckTheme LoadWithSource(dynamic pres, out string source)
        {
            DeckTheme t = new DeckTheme();
            string path = ThemePath(pres);
            if (File.Exists(path))
            {
                source = "file " + path;
                try
                {
                    Bag b = new Bag(Json.Parse(File.ReadAllText(path, Encoding.UTF8)));
                    return FromBag(b, t);
                }
                catch (Exception) { return t; }
            }
            string json = ThemeTagRead(pres);
            if (json != null && json.Trim().Length > 1)
            {
                try
                {
                    Bag b = new Bag(Json.Parse(json));
                    source = "pptx tags (no local theme file on this machine)";
                    return FromBag(b, t);
                }
                catch (Exception) { }
            }
            source = "defaults (no theme file and no wocTheme tag)";
            return t;
        }

        public static DeckTheme FromBag(Bag b, DeckTheme fallback)
        {
            DeckTheme t = new DeckTheme();
            if (fallback != null) t = fallback;
            if (b.Has("primary")) t.Primary = ColorOf(b.Str("primary", null), t.Primary);
            if (b.Has("accent")) t.Accent = ColorOf(b.Str("accent", null), t.Accent);
            if (b.Has("accent2")) t.Accent2 = ColorOf(b.Str("accent2", null), t.Accent2);
            if (b.Has("title")) t.Title = ColorOf(b.Str("title", null), t.Title);
            if (b.Has("text")) t.Text = ColorOf(b.Str("text", null), t.Text);
            if (b.Has("muted")) t.Muted = ColorOf(b.Str("muted", null), t.Muted);
            if (b.Has("surface")) t.Surface = ColorOf(b.Str("surface", null), t.Surface);
            if (b.Has("cardFill"))
            {
                t.CardFill = ColorOf(b.Str("cardFill", null), t.Surface);
                t.HasCardFill = true;
            }
            if (b.Has("cardRadius")) t.CardRadius = Math.Max(0, Math.Min(60, b.Dbl("cardRadius", t.CardRadius)));
            if (b.Has("sectionStyle")) t.SectionStyle = (b.Str("sectionStyle", "") ?? "").Trim().ToLowerInvariant();
            if (b.Has("font")) t.Font = b.Str("font", t.Font);
            if (b.Has("titleFont")) t.TitleFont = b.Str("titleFont", t.TitleFont);
            if (b.Has("footer")) t.Footer = b.Str("footer", t.Footer);
            if (b.Has("pageNumber")) t.PageNumber = b.Flag("pageNumber", t.PageNumber);
            if (b.Has("skipFooterOnCover")) t.SkipFooterOnCover = b.Flag("skipFooterOnCover", t.SkipFooterOnCover);
            return t;
        }

        public Dictionary<string, object> ToBag()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["primary"] = Hex(Primary);
            d["accent"] = Hex(Accent);
            d["accent2"] = Hex(Accent2);
            d["title"] = Hex(Title);
            d["text"] = Hex(Text);
            d["muted"] = Hex(Muted);
            d["surface"] = Hex(Surface);
            d["cardFill"] = HasCardFill ? Hex(CardFill) : null;
            d["cardRadius"] = CardRadius;
            d["sectionStyle"] = SectionStyle;
            d["font"] = Font;
            d["titleFont"] = TitleFont;
            d["footer"] = Footer;
            d["pageNumber"] = PageNumber;
            d["skipFooterOnCover"] = SkipFooterOnCover;
            return d;
        }

        public static string Hex(int ole)
        {
            int r = ole & 0xFF, g = (ole >> 8) & 0xFF, b = (ole >> 16) & 0xFF;
            return "#" + r.ToString("X2", CultureInfo.InvariantCulture) + g.ToString("X2", CultureInfo.InvariantCulture) + b.ToString("X2", CultureInfo.InvariantCulture);
        }
    }

    private static string ThemeDir()
    {
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "wps-office-cooperate", "ppt-themes");
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static string Sha16(string s)
    {
        using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
        {
            byte[] h = sha.ComputeHash(Encoding.UTF8.GetBytes(s));
            StringBuilder sb = new StringBuilder();
            for (int k = 0; k < 8; k++) sb.Append(h[k].ToString("x2", CultureInfo.InvariantCulture));
            return sb.ToString();
        }
    }

    private static string DeckIdentity(dynamic pres)
    {
        string full = Convert.ToString(TryGet(() => (object)pres.FullName, ""), CultureInfo.InvariantCulture);
        if (full == null || full.Length == 0)
            full = Convert.ToString(TryGet(() => (object)pres.Name, "deck"), CultureInfo.InvariantCulture);
        return full.ToLowerInvariant();
    }

    private static string ThemePath(dynamic pres)
    {
        return Path.Combine(ThemeDir(), Sha16(DeckIdentity(pres)) + ".json");
    }

    /// <summary>The tag the theme is mirrored into, so a deck carried to another machine still
    /// knows its own palette (v1.32).</summary>
    private const string ThemeTagName = "wocTheme";

    /// <summary>Read the theme out of the deck's own Tags.  WPS may refuse the whole Tags
    /// collection; a throw here simply means "this deck carries no theme".</summary>
    private static string ThemeTagRead(dynamic pres)
    {
        try
        {
            dynamic tags = pres.Tags;
            if (tags == null) return null;
            int c = (int)tags.Count;
            for (int k = 1; k <= c; k++)
            {
                dynamic t = null;
                try { t = tags.Item(k); } catch (Exception) { continue; }
                string nm = Convert.ToString(TryGet(() => (object)t.Name, ""), CultureInfo.InvariantCulture);
                if (nm == ThemeTagName)
                    return Convert.ToString(TryGet(() => (object)t.Value, ""), CultureInfo.InvariantCulture);
            }
        }
        catch (Exception) { }
        return null;
    }

    /// <summary>Mirror the theme into the deck's Tags.  Returns {supported, readBack, exact} so
    /// the caller can tell "stored in the file too" from "WPS refused it - the local file stays
    /// the only copy" instead of pretending it worked.</summary>
    private static Dictionary<string, object> ThemeTagWrite(dynamic pres, string json, bool dryRun)
    {
        Dictionary<string, object> r = new Dictionary<string, object>();
        if (dryRun)
        {
            // a probe: can we even touch the Tags collection?  (add, read, delete)
            bool ok = false;
            string probe = "{\"probe\":1}";
            try
            {
                dynamic tags = pres.Tags;
                if (tags != null)
                {
                    try { tags.Add(ThemeTagName + "Probe", probe); } catch (Exception) { }
                    int c = (int)tags.Count;
                    for (int k = 1; k <= c; k++)
                    {
                        dynamic t = null;
                        try { t = tags.Item(k); } catch (Exception) { continue; }
                        string nm = Convert.ToString(TryGet(() => (object)t.Name, ""), CultureInfo.InvariantCulture);
                        if (nm == ThemeTagName + "Probe")
                            ok = Convert.ToString(TryGet(() => (object)t.Value, ""), CultureInfo.InvariantCulture) == probe;
                    }
                    try { tags.Delete(ThemeTagName + "Probe"); } catch (Exception) { }
                }
            }
            catch (Exception) { ok = false; }
            r["supported"] = ok;
            r["dryRun"] = true;
            return r;
        }
        bool wrote = false;
        string back = null;
        try
        {
            dynamic tags = pres.Tags;
            if (tags != null)
            {
                try { tags.Add(ThemeTagName, json); wrote = true; }
                catch (Exception)
                {
                    // some builds refuse a duplicate name: drop it, then add again
                    try { tags.Delete(ThemeTagName); } catch (Exception) { }
                    try { tags.Add(ThemeTagName, json); wrote = true; } catch (Exception) { wrote = false; }
                }
                back = ThemeTagRead(pres);
            }
        }
        catch (Exception) { wrote = false; }
        r["supported"] = wrote && back != null && back.Length > 0;
        r["chars"] = back == null ? 0 : back.Length;
        r["exact"] = back == json;
        r["note"] = r["supported"].Equals(true)
            ? "the theme is also stored in the deck (tag wocTheme); save the deck so it travels with it"
            : "WPS refused Presentation.Tags on this build - the theme stays in the local file only";
        return r;
    }


    // ------------------------------------------------------------ colors / text options

    /// <summary>Parse "#RRGGBB" into an OLE colour (0x00BBGGRR: red in the LOW byte).</summary>
    private static int ColorOf(string spec, int fallback)
    {
        if (spec == null) return fallback;
        string s = spec.Trim().TrimStart('#');
        if (s.Length == 6)
        {
            int r = int.Parse(s.Substring(0, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            int g = int.Parse(s.Substring(2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            int b = int.Parse(s.Substring(4, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            return (b << 16) | (g << 8) | r;   // OLE color = 0x00BBGGRR
        }
        return fallback;
    }

    /// <summary>Apply the shared font options (font/size/bold/italic/color/align) to a TextRange.</summary>
    private static void ApplyFont(dynamic range, Bag a)
    {
        string font = a.Str("font", null);
        if (font != null) { try { range.Font.Name = font; range.Font.NameFarEast = font; } catch (Exception) { } }
        if (a.Has("size")) { try { range.Font.Size = Convert.ToSingle(a.Dbl("size", 18), CultureInfo.InvariantCulture); } catch (Exception) { } }
        if (a.Has("bold")) { try { range.Font.Bold = a.Flag("bold", false) ? -1 : 0; } catch (Exception) { } }
        if (a.Has("italic")) { try { range.Font.Italic = a.Flag("italic", false) ? -1 : 0; } catch (Exception) { } }
        string color = a.Str("color", null);
        if (color != null) { try { range.Font.Color.RGB = ColorOf(color, 0); } catch (Exception) { } }
        string align = a.Str("align", null);
        if (align != null)
        {
            int v = -1; // ppAlignLeft
            string lo = align.ToLowerInvariant();
            if (lo == "center" || lo == "\u5c45\u4e2d") v = 2;
            else if (lo == "right" || lo == "\u5c45\u53f3") v = 3;
            else if (lo == "justify" || lo == "\u4e24\u7aef\u5bf9\u9f50") v = 4;
            try { range.ParagraphFormat.Alignment = v; } catch (Exception) { }
        }
    }

    private static string TextFrom(Bag a)
    {
        string file = a.Str("textFile", null);
        if (file != null)
        {
            if (!File.Exists(file)) throw new Fail("BAD_ARGS", "text file not found: " + file);
            return File.ReadAllText(file, Encoding.UTF8);
        }
        return a.Need("text");
    }

    // ------------------------------------------------------------ doctor / status

    private static object Doctor(Bag a)
    {
        Dictionary<string, object> apps = new Dictionary<string, object>();
        apps["wpsPpt"] = new Dictionary<string, object> { { "progId", WPS_WPP }, { "installed", Installed(WPS_WPP) } };
        apps["msPpt"] = new Dictionary<string, object> { { "progId", "PowerPoint.Application" }, { "installed", Installed("PowerPoint.Application") } };
        dynamic app = Running(WPS_WPP);
        List<object> open = new List<object>();
        if (app != null)
        {
            int n = 0;
            try { n = (int)app.Presentations.Count; }
            catch (Exception) { }
            for (int k = 1; k <= n; k++)
            {
                dynamic p = null;
                try { p = app.Presentations.Item(k); }
                catch (Exception) { continue; }
                open.Add(Convert.ToString(TryGet(() => (object)p.Name, "?"), CultureInfo.InvariantCulture));
            }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["apps"] = apps;
        r["running"] = app != null;
        r["processes"] = new Dictionary<string, object> { { "wpp", ProcessCount("wpp") } };
        r["openPresentations"] = open;
        r["renderNote"] = "render goes through the clipboard (Slide.Copy -> EMF -> PNG); Slide.Export is not used because wpp.exe-written files are transparently encrypted on this machine family.";
        return r;
    }

    private static object Status(Bag a)
    {
        dynamic app = App(false, false);
        List<object> list = new List<object>();
        int count = 0;
        if (app != null)
        {
            try { count = (int)app.Presentations.Count; }
            catch (Exception) { }
            string active = Convert.ToString(TryGet(() => (object)app.ActivePresentation.Name, ""), CultureInfo.InvariantCulture);
            for (int k = 1; k <= count; k++)
            {
                dynamic p = null;
                try { p = app.Presentations.Item(k); }
                catch (Exception) { continue; }
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["name"] = Convert.ToString(TryGet(() => (object)p.Name, "?"), CultureInfo.InvariantCulture);
                d["path"] = Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture);
                d["saved"] = TryGet(() => (object)p.Saved, true);
                d["readOnly"] = TryGet(() => (object)p.ReadOnly, false);
                d["slides"] = TryGet(() => (object)p.Slides.Count, 0);
                d["active"] = Convert.ToString(d["name"], CultureInfo.InvariantCulture) == active;
                list.Add(d);
            }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["running"] = app != null;
        r["presentations"] = list;
        r["processes"] = new Dictionary<string, object> { { "wpp", ProcessCount("wpp") } };
        return r;
    }

    // ------------------------------------------------------------ open / read / search / selection

    private static object OpenPres(Bag a)
    {
        string full = FullPathOf(a.Need("doc"));
        bool create = a.Flag("create", false);
        bool readOnly = a.Flag("readOnly", false);
        bool show = a.Flag("show", true);
        bool existed = FindOpen(full) != null;
        bool fileExisted = File.Exists(full);
        if (create)
        {
            if (readOnly) throw new Fail("BAD_ARGS", "open -Create cannot be combined with -ReadOnly");
            if (existed)
                throw new Fail("ALREADY_OPEN", "The presentation is already open: " + full
                    + " - -Create only makes a new file and will not replace or take over an open deck.");
            if (fileExisted)
                throw new Fail("FILE_EXISTS", "The file already exists: " + full
                    + " - -Create refuses to overwrite or take over an existing presentation. Omit -Create to open it.");
            if (Directory.Exists(full))
                throw new Fail("BAD_ARGS", "The path is a directory, not a presentation file: " + full);
        }
        else if (!existed && !fileExisted)
        {
            throw new Fail("NOT_FOUND", "The presentation does not exist: " + full
                + ". Nothing was created. If (and only if) the user asked for a NEW deck, pass -Create;"
                + " otherwise check the path with status.");
        }
        dynamic p = existed ? FindOpen(full) : null;
        if (p == null) p = OpenPath(full, show, readOnly, create);
        MarkerSet(full);
        if (show)
        {
            // An earlier hidden / window-less open leaves the user staring at nothing while we edit.
            try { dynamic app = App(false, false); if (app != null) app.Visible = true; } catch (Exception) { }
            int wins = 0;
            try { wins = (int)p.Windows.Count; } catch (Exception) { }
            if (wins == 0) { try { p.NewWindow(); } catch (Exception) { } }
            try { p.Windows(1).Activate(); } catch (Exception) { }
        }
        if (!a.Flag("noHint", false) && !HintLease.HintOff())   // v1.37: hint-off.txt / WOC_HINT_OFF
        {
            bool marked = ApplyTitleMarker(p, true);
            try { TitleStateSet(Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture), true); } catch (Exception) { }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["name"] = Convert.ToString(TryGet(() => (object)p.Name, "?"), CultureInfo.InvariantCulture);
        r["path"] = Convert.ToString(TryGet(() => (object)p.FullName, full), CultureInfo.InvariantCulture);
        r["readOnly"] = TryGet(() => (object)p.ReadOnly, false);
        r["saved"] = TryGet(() => (object)p.Saved, true);
        r["slides"] = TryGet(() => (object)p.Slides.Count, 0);
        double w = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double h = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        r["slideSize"] = new Dictionary<string, object> { { "w", Math.Round(w, 1) }, { "h", Math.Round(h, 1) }, { "ratio", Math.Round(w / h, 3) } };
        r["how"] = existed ? "reused" : (create ? "created" : "opened");
        if (create)
            r["note"] = "a NEW presentation was created because -Create was passed; existing files are never overwritten";
        return r;
    }

    private static object ReadPres(Bag a)
    {
        dynamic p = RequirePres(a, true);
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        int from = Math.Max(1, a.Int("from", 1));
        int count = a.Int("count", 0);
        int textLimit = a.Int("textLimit", 160);
        List<object> items = new List<object>();
        int last = count <= 0 ? n : Math.Min(n, from + count - 1);
        for (int k = from; k <= last; k++)
        {
            dynamic s = p.Slides.Item(k);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["i"] = k;
            d["layout"] = Convert.ToString(TryGet(() => (object)s.Layout, ""), CultureInfo.InvariantCulture);
            List<object> shapes = new List<object>();
            int sc = 0;
            try { sc = (int)s.Shapes.Count; }
            catch (Exception) { }
            bool badge = false;
            for (int j = 1; j <= sc; j++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(j); }
                catch (Exception) { continue; }
                string shName = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (IsTakeoverMark(shName)) { badge = true; continue; }
                shapes.Add(ShapeInfo(sh, j, textLimit));
            }
            d["shapes"] = shapes;
            if (badge) d["takeoverBadge"] = true;
            string notes = "";
            try { notes = (string)s.NotesPage.Shapes.Placeholders(2).TextFrame.TextRange.Text; }
            catch (Exception) { }
            if (notes == null) notes = "";
            if (notes.Length > textLimit) notes = notes.Substring(0, textLimit) + "...";
            if (notes.Trim().Length > 0) d["notes"] = notes.Replace("\r", "\n");
            items.Add(d);
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["name"] = Convert.ToString(TryGet(() => (object)p.Name, "?"), CultureInfo.InvariantCulture);
        r["slides"] = n;
        r["from"] = from;
        r["to"] = last;
        r["items"] = items;
        if (from > 1 || last < n) r["note"] = "showing slides " + from + ".." + last + " of " + n + "; use -From/-Count to page";
        return r;
    }

    private static object SearchPres(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string needle = a.Need("text");
        int max = a.Int("max", 50);
        bool icase = !a.Flag("case", false);
        List<object> hits = new List<object>();
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        for (int k = 1; k <= n && hits.Count < max; k++)
        {
            dynamic s = p.Slides.Item(k);
            int sc = 0;
            try { sc = (int)s.Shapes.Count; }
            catch (Exception) { }
            for (int j = 1; j <= sc && hits.Count < max; j++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(j); }
                catch (Exception) { continue; }
                string shName = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (IsTakeoverMark(shName)) continue;
                string text = ShapeText(sh);
                if (text.Length == 0) continue;
                int pos = icase ? text.ToLowerInvariant().IndexOf(needle.ToLowerInvariant(), StringComparison.Ordinal)
                                : text.IndexOf(needle, StringComparison.Ordinal);
                if (pos < 0) continue;
                int start = Math.Max(0, pos - 30);
                int len = Math.Min(text.Length - start, needle.Length + 60);
                hits.Add(new Dictionary<string, object> {
                    { "slide", k },
                    { "shape", shName },
                    { "snippet", text.Substring(start, len).Replace("\r", "\n") }
                });
            }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["hits"] = hits;
        r["count"] = hits.Count;
        return r;
    }

    private static object SelectionCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic app = App(false, false);
        Dictionary<string, object> r = new Dictionary<string, object>();
        dynamic win = TryGet(() => (object)app.ActiveWindow, null) as object;
        if (win == null)
        {
            r["note"] = "no active window (presentation open without -Show); selection unknown";
            return r;
        }
        int cur = 0;
        try { cur = (int)win.Selection.SlideRange.SlideIndex; }
        catch (Exception) { }
        r["slide"] = cur;
        List<object> sel = new List<object>();
        try
        {
            int c = (int)win.Selection.ShapeRange.Count;
            for (int k = 1; k <= c; k++)
                sel.Add(Convert.ToString(TryGet(() => (object)win.Selection.ShapeRange.Item(k).Name, "?"), CultureInfo.InvariantCulture));
        }
        catch (Exception) { }
        r["selectedShapes"] = sel;
        return r;
    }

    // ------------------------------------------------------------ slide management (+ presets)

    private static object SlideCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string action = a.Str("action", "add").ToLowerInvariant();
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }

        if (action == "add")
        {
            int at = a.Int("at", n + 1);
            if (at < 1 || at > n + 1) throw new Fail("BAD_ARGS", "-At " + at + " out of range (1.." + (n + 1) + ")");
            string preset = a.Str("preset", null);
            int layout = a.Int("layout", 12); // ppLayoutBlank by default
            if (preset != null) layout = 12;
            dynamic s = p.Slides.Add(at, layout);
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["added"] = at;
            r["slides"] = n + 1;
            if (preset != null)
            {
                List<string> problems;
                r["preset"] = BuildPreset(p, s, a, out problems);
                if (problems != null && problems.Count > 0) r["presetNotes"] = problems;
            }
            return r;
        }
        if (action == "dup")
        {
            int index = a.Int("index", 0);
            if (index < 1 || index > n) throw new Fail("BAD_ARGS", "-Index " + index + " out of range (1.." + n + ")");
            int at = a.Int("at", n + 1);
            // Slide.Duplicate() goes through the clipboard and leaves the slide there.  Without this
            // the user's copied text/image is gone AND the next render's clipboard snapshot meets a
            // slide format it must not read (that killed the helper process - 2026-11-03).  Keep the
            // simple content, do the duplicate, then put the user's clipboard back.
            dynamic s = null;
            using (ClipboardKeeper.Keep())
            {
                s = p.Slides.Item(index).Duplicate();
                ClipboardKeeper.Sync();
            }
            int newIdx = (int)TryGet(() => (object)s.SlideIndex, n + 1);
            if (at != newIdx) { try { s.MoveTo(at); newIdx = at; } catch (Exception) { } }
            return new Dictionary<string, object> { { "duplicated", index }, { "added", newIdx }, { "slides", n + 1 } };
        }
        if (action == "move")
        {
            int index = a.Int("index", 0);
            int to = a.Int("to", 0);
            if (index < 1 || index > n) throw new Fail("BAD_ARGS", "-Index out of range");
            if (to < 1 || to > n) throw new Fail("BAD_ARGS", "-To out of range");
            p.Slides.Item(index).MoveTo(to);
            return new Dictionary<string, object> { { "moved", index }, { "to", to }, { "slides", n } };
        }
        if (action == "delete")
        {
            int index = a.Int("index", 0);
            if (index < 1 || index > n) throw new Fail("BAD_ARGS", "-Index out of range");
            p.Slides.Item(index).Delete();
            return new Dictionary<string, object> { { "deleted", index }, { "slides", n - 1 } };
        }
        if (action == "reuse") return KReuse(a);
        throw new Fail("BAD_ARGS", "slide -Action must be add|dup|move|delete|reuse");
    }

    /// <summary>Preset layouts.  The five original ones (title / section / bullets / two / end) keep
    /// their look; v1.31 adds eight finished layouts (cards / stats / timeline / process / compare /
    /// summary / gallery / split) drawn on a 960x540 design canvas and scaled to the deck (see
    /// Kinds.cs).  Both families return {preset, slide, shapes, overflowWarnings, ..}.</summary>
    private static object BuildPreset(dynamic pres, dynamic slide, Bag a, out List<string> problems)
    {
        problems = new List<string>();
        List<string> notes = problems;
        string preset = a.Str("preset", "").ToLowerInvariant();
        DeckTheme th = DeckTheme.Load(pres);
        if (IsFinishedPreset(preset))
        {
            // A layout that fails half way through leaves the slide deleted, not half drawn
            // (measured: a failed picture layout used to leave an orphan page behind).
            try { return BuildFinishedSlide(pres, slide, a, preset, th, out problems); }
            catch (Exception)
            {
                try { slide.Delete(); } catch (Exception) { }
                throw;
            }
        }
        string made = BuildLegacyPreset(pres, slide, a, preset, th, notes);
        return PresetReport(pres, slide, made, problems);
    }

    private static bool IsFinishedPreset(string p)
    {
        return p == "cards" || p == "stats" || p == "timeline" || p == "process"
            || p == "compare" || p == "summary" || p == "gallery" || p == "split"
            || p == "canvas" || p == "grid";
    }

    /// <summary>Preset layouts (borrowed idea from dsh-office's ready-made slides, deliberately simple):
    /// title / section / bullets / two / end. Geometry derives from the deck's slide size.</summary>
    private static string BuildLegacyPreset(dynamic pres, dynamic slide, Bag a, string preset, DeckTheme th, List<string> problems)
    {
        List<string> notes = problems;   // C#5: an out parameter cannot be captured by a lambda
        double W = Convert.ToDouble(TryGet(() => (object)pres.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double H = Convert.ToDouble(TryGet(() => (object)pres.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        string title = a.Str("title", "");
        if (preset != "end" && title.Length == 0) throw new Fail("BAD_ARGS", "presets need -Title (except end)");

        // colour block / rule
        Action<double, double, double, double, int, string> bar =
            delegate(double l, double t, double w, double h, int fill, string barName)
        {
            dynamic shp = slide.Shapes.AddShape(1, (float)l, (float)t, (float)w, (float)h);  // msoShapeRectangle
            try { shp.Fill.Solid(); shp.Fill.ForeColor.RGB = fill; } catch (Exception) { }
            try { shp.Line.Visible = 0; } catch (Exception) { }
            if (barName != null) { try { shp.Name = barName; } catch (Exception) { } }
        };

        // text box: geometry, text, size, bold(-1/0), align, colour, font overrides, bullets
        Action<double, double, double, double, string, float, int, string, int, string, string, bool> box =
            delegate(double l, double t, double w, double h, string text, float size, int bold, string align, int color, string boxName, string fontName, bool bulleted)
        {
            if (text == null || text.Length == 0) return;
            dynamic tb = slide.Shapes.AddTextbox(1, (float)l, (float)t, (float)w, (float)h);
            if (boxName != null) { try { tb.Name = boxName; } catch (Exception) { } }
            dynamic tr = tb.TextFrame.TextRange;
            // \r = a real paragraph mark (a \n stays an in-paragraph line break in WPS, which
            // would give the whole block a single bullet); bullets therefore need \r.
            tr.Text = bulleted ? text.Replace("\\n", "\r").Replace("\n", "\r") : text.Replace("\\n", "\n");
            size = AutoFitSize(text, size, w, h);   // shrink instead of overflowing
            try
            {
                tr.Font.Size = size;
                tr.Font.Bold = bold;
                tr.Font.Color.RGB = color;
                string fn = fontName != null ? fontName : th.Font;
                tr.Font.Name = fn;
                tr.Font.NameFarEast = fn;
            }
            catch (Exception) { }
            int al = align == "center" ? 2 : align == "right" ? 3 : 1;
            try { tr.ParagraphFormat.Alignment = al; } catch (Exception) { }
            try { tb.TextFrame.WordWrap = -1; } catch (Exception) { }
            if (bulleted)
            {
                try
                {
                    // per paragraph: setting ParagraphFormat once only reached the first one
                    int pc = (int)tr.Paragraphs().Count;
                    for (int pi = 1; pi <= pc; pi++)
                    {
                        dynamic pf = tr.Paragraphs(pi).ParagraphFormat;
                        pf.Bullet.Visible = -1;
                        pf.Bullet.Type = 1;          // ppBulletUnnumbered
                        pf.Bullet.Character = 8226;   // bullet dot
                        pf.Bullet.RelativeSize = 0.9;
                        try { pf.SpaceWithin = 1.25f; } catch (Exception) { }
                        try { pf.SpaceAfter = 10f; } catch (Exception) { }
                    }
                }
                catch (Exception) { notes.Add("bullet formatting not accepted by this WPS build; text was written without bullets"); }
            }
        };

        List<object> items = a.List("items");
        StringBuilder lines = new StringBuilder();
        foreach (object it in items)
        {
            if (it is string) { lines.Append((string)it); }
            else
            {
                Bag ib = null;
                try { ib = new Bag(it); }
                catch (Exception) { }
                if (ib != null) lines.Append(ib.Str("text", ""));
                else lines.Append(Convert.ToString(it, CultureInfo.InvariantCulture));
            }
            lines.Append("\n");
        }
        string bodyText = lines.ToString().TrimEnd('\n');
        string subtitle = a.Str("subtitle", null);
        string number = a.Str("number", null);

        if (preset == "title")
        {
            bar(0, H * 0.74, W, H * 0.26, th.Primary, "coverBand");
            box(W * 0.08, H * 0.26, W * 0.84, H * 0.26, title, 40, -1, "center", th.Title, "title", th.TitleFont, false);
            bar(W * 0.42, H * 0.545, W * 0.16, 5, th.Accent, "accentLine");
            box(W * 0.08, H * 0.77, W * 0.84, H * 0.18, subtitle, 20, 0, "center", th.White, "subtitle", th.Font, false);
            return "title";
        }
        if (preset == "section")
        {
            // v1.31: four looks, picked by the theme token sectionStyle (solid|side|band|number).
            // Default (empty) keeps the original left band.
            string style = th.SectionStyle == null ? "" : th.SectionStyle;
            if (style == "solid")
            {
                bar(0, 0, W, H, th.Primary, "sectionGround");
                box(W * 0.08, H * 0.26, W * 0.34, H * 0.20, number, 72, -1, "left", th.White, "number", th.TitleFont, false);
                bar(W * 0.08, H * 0.50, W * 0.10, 5, th.Accent, "accentLine");
                box(W * 0.08, H * 0.55, W * 0.84, H * 0.22, title, 40, -1, "left", th.White, "sectionTitle", th.TitleFont, false);
                return "section";
            }
            if (style == "band")
            {
                bar(0, H * 0.33, W, H * 0.30, th.Primary, "sectionBand");
                box(W * 0.06, H * 0.33, W * 0.16, H * 0.30, number, 44, -1, "center", th.White, "number", th.TitleFont, false);
                box(W * 0.24, H * 0.33, W * 0.70, H * 0.30, title, 34, -1, "left", th.White, "sectionTitle", th.TitleFont, false);
                bar(W * 0.06, H * 0.70, W * 0.10, 5, th.Accent, "accentLine");
                return "section";
            }
            if (style == "number")
            {
                box(W * 0.48, H * 0.10, W * 0.46, H * 0.64, number, 220, -1, "right",
                    KMix(th.Primary, th.White, 0.86), "number", th.TitleFont, false);
                bar(W * 0.08, H * 0.40, W * 0.08, 5, th.Accent, "accentLine");
                box(W * 0.08, H * 0.46, W * 0.38, H * 0.22, title, 36, -1, "left", th.Title, "sectionTitle", th.TitleFont, false);
                return "section";
            }
            bar(0, 0, W * 0.30, H, th.Primary, "sectionBand");
            box(0, H * 0.34, W * 0.30, H * 0.22, number, 54, -1, "center", th.White, "number", th.TitleFont, false);
            box(W * 0.38, H * 0.40, W * 0.56, H * 0.18, title, 36, -1, "left", th.Title, "sectionTitle", th.TitleFont, false);
            bar(W * 0.38, H * 0.605, W * 0.10, 5, th.Accent, "accentLine");
            return "section";
        }
        if (preset == "bullets")
        {
            box(W * 0.06, H * 0.055, W * 0.88, H * 0.13, title, 30, -1, "left", th.Title, "title", th.TitleFont, false);
            bar(W * 0.06, H * 0.195, W * 0.09, 5, th.Accent, "accentLine");
            // body stops at 78% so a table or a picture can still go underneath without collisions
            box(W * 0.08, H * 0.25, W * 0.84, H * 0.50, bodyText, 20, 0, "left", th.Text, "body", th.Font, true);
            return "bullets";
        }
        if (preset == "two")
        {
            box(W * 0.06, H * 0.055, W * 0.88, H * 0.13, title, 30, -1, "left", th.Title, "title", th.TitleFont, false);
            bar(W * 0.06, H * 0.195, W * 0.09, 5, th.Accent, "accentLine");
            string leftText = items.Count > 0 ? Convert.ToString(items[0], CultureInfo.InvariantCulture) : "";
            string rightText = items.Count > 1 ? Convert.ToString(items[1], CultureInfo.InvariantCulture) : "";
            box(W * 0.05, H * 0.26, W * 0.42, H * 0.62, leftText, 18, 0, "left", th.Text, "left", th.Font, true);
            bar(W * 0.495, H * 0.28, 2, H * 0.56, th.Muted, "divider");
            box(W * 0.53, H * 0.26, W * 0.42, H * 0.62, rightText, 18, 0, "left", th.Text, "right", th.Font, true);
            return "two";
        }
        if (preset == "end")
        {
            bar(0, 0, W, H, th.Primary, "endBackground");
            box(W * 0.08, H * 0.34, W * 0.84, H * 0.22, a.Str("title", "\u8c22\u8c22"), 40, -1, "center", th.White, "title", th.TitleFont, false);
            bar(W * 0.42, H * 0.60, W * 0.16, 5, th.Accent, "accentLine");
            box(W * 0.08, H * 0.66, W * 0.84, H * 0.14, subtitle, 18, 0, "center", th.White, "subtitle", th.Font, false);
            return "end";
        }
        throw new Fail("BAD_ARGS", "unknown preset \"" + preset + "\"; use title|section|bullets|two|end"
            + " or a finished layout cards|stats|timeline|process|compare|summary|gallery|split"
            + " (or -Layout <n> for a raw PowerPoint layout)");
    }

    /// <summary>Rough Chinese-text capacity check: shrink the font instead of letting text spill
    /// out of its box (a spilled box is the most common defect in generated decks).</summary>
    private static float AutoFitSize(string text, float size, double w, double h)
    {
        if (text == null || text.Length == 0 || w <= 0 || h <= 0) return size;
        // CJK glyph ≈ 1.0 em wide, Latin ≈ 0.55 em; line height ≈ 1.3 em
        double em = 0;
        foreach (char c in text)
        {
            if (c == '\n' || c == '\r') continue;
            em += c > 0x2E80 ? 1.0 : 0.55;
        }
        double perLine = Math.Max(1.0, w / size);
        double lineCount = Math.Ceiling(em / perLine);
        double needed = lineCount * size * 1.35;
        if (needed <= h) return size;
        float shrunk = (float)Math.Floor(size * (h / needed) * 10) / 10f;
        return Math.Max(9f, shrunk);
    }


    // ------------------------------------------------------------ text batch (anchor-checked, atomic)

    private static object TextCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        List<object> items = a.List("items");
        if (items.Count == 0)
        {
            // single-shot form: -Slide N [-Shape name] (-Text | -TextFile) [-Expect ...]
            Dictionary<string, object> one = new Dictionary<string, object>();
            one["slide"] = a.Int("slide", 0);
            if (a.Str("shape", null) != null) one["shape"] = a.Str("shape", null);
            if (a.Str("expect", null) != null) one["expect"] = a.Str("expect", null);
            string file = a.Str("textFile", null);
            one[file != null ? "textFile" : "text"] = file != null ? file : TextFrom(a);
            items.Add(one);
        }

        // pass 1: resolve + validate everything first (anchor semantics like revise/write)
        List<dynamic> shapePlan = new List<dynamic>();
        List<string> newTexts = new List<string>();
        List<string> oldTexts = new List<string>();
        int itemNo = 0;
        foreach (object raw in items)
        {
            itemNo++;
            Bag it = new Bag(raw);
            int slideIdx = it.Int("slide", 0);
            if (slideIdx < 1) throw new Fail("BAD_ARGS", "every text item needs \"slide\" (1-based)");
            dynamic slide = SlideAt(p, slideIdx);
            string shapeName = it.Str("shape", null);
            dynamic sh = null;
            int count = 0;
            try { count = (int)slide.Shapes.Count; }
            catch (Exception) { }
            if (shapeName != null)
            {
                // v1.41: say WHICH item failed - a bare "no shape named X" left the caller guessing
                // which slide was wrong and the all-or-nothing check then looked like a bug.
                try { sh = ResolveShape(slide, it, "shape", "shapeIdx", true); }
                catch (Fail f)
                {
                    throw new Fail(f.Code, "item " + itemNo + " of " + items.Count + " (slide " + slideIdx + "): "
                        + f.Message + " - no item was changed");
                }
            }
            else
            {
                // default resolution on the item bag: title placeholder, else first text shape
                for (int k = 1; k <= count; k++)
                {
                    dynamic cand = slide.Shapes.Item(k);
                    if (PlaceholderTypeOf(cand) == 1) { sh = cand; break; }
                }
                if (sh == null)
                    for (int k = 1; k <= count; k++)
                    {
                        dynamic cand = slide.Shapes.Item(k);
                        if (ShapeText(cand).Length > 0) { sh = cand; break; }
                    }
                if (sh == null) throw new Fail("BAD_ARGS", "no text shape on slide " + slideIdx + "; add \"shape\" or create a textbox first");
            }
            string cur = ShapeText(sh);
            string expect = it.Str("expect", null);
            if (expect != null && !cur.StartsWith(expect, StringComparison.Ordinal))
                throw new Fail("ANCHOR_MISSING", "slide " + slideIdx + " shape \"" + shapeName + "\" does not start with \"" + expect + "\" (current: \"" + Clip(cur, 60) + "\"); nothing was changed");
            string newText = null;
            string tf = it.Str("textFile", null);
            if (tf != null)
            {
                if (!File.Exists(tf)) throw new Fail("BAD_ARGS", "text file not found: " + tf);
                newText = NormalizeParagraphs(File.ReadAllText(tf, Encoding.UTF8));
            }
            else newText = NormalizeParagraphs(it.Need("text"));
            shapePlan.Add(sh);
            oldTexts.Add(cur);
            newTexts.Add(newText);
        }

        // pass 2: apply, roll back on failure
        int done = 0;
        try
        {
            for (int k = 0; k < shapePlan.Count; k++)
            {
                object[] geo = PinFrame((object)shapePlan[k]);   // v1.41: a text write must not resize the box
                object[] fontState = SnapshotFont((object)shapePlan[k]);   // v1.42: nor reset its typeface
                shapePlan[k].TextFrame.TextRange.Text = newTexts[k];
                RestoreFont((object)shapePlan[k], fontState);
                RestoreFrame((object)shapePlan[k], geo);
                done++;
            }
        }
        catch (Exception e)
        {
            int rolled = 0;
            for (int k = done - 1; k >= 0; k--)
            {
                try { shapePlan[k].TextFrame.TextRange.Text = oldTexts[k]; rolled++; }
                catch (Exception) { }
            }
            throw new Fail("COM_ERROR", "text batch stopped after " + done + " item(s): " + Clean(e.Message) + "; rolled back " + rolled + " item(s)");
        }

        List<object> applied = new List<object>();
        for (int k = 0; k < shapePlan.Count; k++)
        {
            Bag it = new Bag(items[k]);
            string after = Clip(ShapeText(shapePlan[k]), 90);
            applied.Add(new Dictionary<string, object> {
                { "slide", it.Int("slide", 0) },
                { "shape", Convert.ToString(TryGet(() => (object)shapePlan[k].Name, ""), CultureInfo.InvariantCulture) },
                { "before", Clip(oldTexts[k], 60) },
                { "textAfter", after }
            });
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["applied"] = applied;
        r["count"] = applied.Count;
        r["note"] = "compare every textAfter against what you intended - that is the cheapest way to catch a wrong-shape write";
        return r;
    }

    private static string Clip(string s, int n)
    {
        if (s == null) return "";
        s = s.Replace("\r", " ").Replace("\n", " ");
        return s.Length > n ? s.Substring(0, n) + "..." : s;
    }

    // ------------------------------------------------------------ textbox / image / table / shape

    /// <summary>v1.41: WPS re-fits a text frame to its text whenever the text or the font changes
    /// (TextFrame.AutoSize defaults to "shape to fit text"), so a box the caller sized collapses to
    /// the text height after the command returns - e.g. -H 48 came back as 31.5. Pin the frame
    /// (auto-size off) before the write and put the caller's geometry back afterwards.</summary>
    private static object[] PinFrame(dynamic sh)
    {
        object[] geo = new object[4];
        try { geo[0] = sh.Left; geo[1] = sh.Top; geo[2] = sh.Width; geo[3] = sh.Height; }
        catch (Exception) { }
        try { sh.TextFrame.AutoSize = 0; } catch (Exception) { }
        return geo;
    }

    private static void RestoreFrame(dynamic sh, object[] geo)
    {
        if (geo == null) return;
        try { sh.TextFrame.AutoSize = 0; } catch (Exception) { }
        try
        {
            if (geo[0] != null) sh.Left = geo[0];
            if (geo[1] != null) sh.Top = geo[1];
            if (geo[2] != null) sh.Width = geo[2];
            if (geo[3] != null) sh.Height = geo[3];
        }
        catch (Exception) { }
    }

    /// <summary>v1.42: writing TextRange.Text makes WPS re-apply the slide default font (SimSun), so a
    /// title that had been styled lost its typeface and the caller needed a second format command to
    /// put it back. Snapshot the run font first, restore it after the write - the same idea as
    /// PinFrame/ RestoreFrame, but for type instead of geometry.</summary>
    private static object[] SnapshotFont(dynamic sh)
    {
        object[] f = new object[5];
        try
        {
            dynamic ft = sh.TextFrame.TextRange.Font;
            f[0] = TryGet(() => (object)ft.Name, null);
            f[1] = TryGet(() => (object)ft.NameFarEast, null);
            f[2] = TryGet(() => (object)ft.Size, null);
            f[3] = TryGet(() => (object)ft.Bold, null);
            f[4] = TryGet(() => (object)ft.Color.RGB, null);
        }
        catch (Exception) { }
        return f;
    }

    private static void RestoreFont(dynamic sh, object[] f)
    {
        if (f == null) return;
        try
        {
            dynamic ft = sh.TextFrame.TextRange.Font;
            string n = f[0] == null ? "" : Convert.ToString(f[0], CultureInfo.InvariantCulture);
            string ea = f[1] == null ? "" : Convert.ToString(f[1], CultureInfo.InvariantCulture);
            if (n.Length > 0) ft.Name = n;
            if (ea.Length > 0) ft.NameFarEast = ea;
            if (f[2] != null && Convert.ToDouble(f[2], CultureInfo.InvariantCulture) > 0) ft.Size = f[2];
            // -1 = msoTrue, 0 = msoFalse, -2 = mixed: only restore a decided value.
            if (f[3] != null && Convert.ToInt32(f[3], CultureInfo.InvariantCulture) >= -1) ft.Bold = f[3];
            if (f[4] != null) ft.Color.RGB = f[4];
        }
        catch (Exception) { }
    }

    /// <summary>v1.41: a paragraph break in PowerPoint is CR, so a LF written through
    /// TextRange.Text collapses to a space inside one paragraph (three lines came back as one line).
    /// Accept the JSON-escaped "\\n", a real LF, or CRLF and emit CR per line.</summary>
    private static string NormalizeParagraphs(string text)
    {
        if (text == null) return null;
        return text.Replace("\\r\\n", "\n").Replace("\\n", "\n").Replace("\r\n", "\n").Replace("\n", "\r");
    }

    private static object TextboxCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        double W = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double H = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        double l = a.Dbl("l", W * 0.08), t = a.Dbl("t", H * 0.35), w = a.Dbl("w", W * 0.84), h = a.Dbl("h", H * 0.2);
        dynamic tb = slide.Shapes.AddTextbox(1, (float)l, (float)t, (float)w, (float)h);
        string boxName = a.Str("name", null);
        if (boxName != null) { try { tb.Name = boxName; } catch (Exception) { } }
        dynamic tr = tb.TextFrame.TextRange;
        object[] frame = PinFrame((object)tb);   // v1.41: keep the requested box (no shrink-to-fit)
        tr.Text = NormalizeParagraphs(TextFrom(a));   // v1.41: one line per paragraph mark
        // v1.39 (P0-1): -Font absent => inherit the deck theme font (what slide -Preset and the
        // Kinds.cs layouts do); a hand-made textbox used to fall back to WPS's SimSun default.
        string font = a.Str("font", null);
        bool fontInherited = false;
        if (font == null || font.Trim().Length == 0) { font = DeckTheme.Load(p).Font; fontInherited = true; }
        ApplyFont(tr, a);
        try { tr.Font.Name = font; tr.Font.NameFarEast = font; } catch (Exception) { }
        dynamic tf = tb.TextFrame;
        // v1.39 (P0-1): zero the ~7.2 pt default frame margins, or honour -Margin <pt>.
        // margin 0 is a valid explicit value; a negative margin keeps the WPS defaults (escape hatch).
        double margin = a.Has("margin") ? a.Dbl("margin", 0) : 0;
        if (margin >= 0)
        {
            try { tf.MarginLeft = (float)margin; tf.MarginRight = (float)margin; tf.MarginTop = (float)margin; tf.MarginBottom = (float)margin; }
            catch (Exception) { }
        }
        try { tf.VerticalAnchor = 1; } catch (Exception) { }
        try { tf.WordWrap = -1; } catch (Exception) { }
        // WPS re-fit the box when the text was written: put the requested geometry back so the
        // box (and the fits check below) uses the size the caller asked for, like Kinds.cs does.
        try { tb.Left = (float)l; tb.Top = (float)t; tb.Width = (float)w; tb.Height = (float)h; } catch (Exception) { }
        RestoreFrame((object)tb, frame);   // v1.41: second pass - WPS re-fits again after the geometry write
        string name = Convert.ToString(TryGet(() => (object)tb.Name, ""), CultureInfo.InvariantCulture);
        // read-back so one command is enough to verify the theme font / margins (acceptance: no
        // -Font => font.nameFarEast equals the theme font)
        double rbSize = Convert.ToDouble(TryGet(() => (object)tr.Font.Size, (object)18.0), CultureInfo.InvariantCulture);
        if (rbSize <= 0 || rbSize > 500) rbSize = a.Dbl("size", 18);
        double ml = Convert.ToDouble(TryGet(() => (object)tf.MarginLeft, (object)0.0), CultureInfo.InvariantCulture);
        double mr = Convert.ToDouble(TryGet(() => (object)tf.MarginRight, (object)0.0), CultureInfo.InvariantCulture);
        double mt = Convert.ToDouble(TryGet(() => (object)tf.MarginTop, (object)0.0), CultureInfo.InvariantCulture);
        double mb = Convert.ToDouble(TryGet(() => (object)tf.MarginBottom, (object)0.0), CultureInfo.InvariantCulture);
        double boxW = Convert.ToDouble(TryGet(() => (object)tb.Width, (object)w), CultureInfo.InvariantCulture);
        double boxH = Convert.ToDouble(TryGet(() => (object)tb.Height, (object)h), CultureInfo.InvariantCulture);
        string shown = ShapeText(tb);
        double need = KNeedHeight(shown, Math.Max(1.0, boxW - ml - mr), Math.Max(1.0, rbSize));
        bool fits = need <= boxH * 1.02;
        Dictionary<string, object> rb = new Dictionary<string, object>();
        rb["name"] = Convert.ToString(TryGet(() => (object)tr.Font.Name, ""), CultureInfo.InvariantCulture);
        rb["nameFarEast"] = Convert.ToString(TryGet(() => (object)tr.Font.NameFarEast, ""), CultureInfo.InvariantCulture);
        rb["size"] = Math.Round(rbSize, 1);
        rb["inherited"] = fontInherited;
        Dictionary<string, object> mg = new Dictionary<string, object>();
        mg["l"] = Math.Round(ml, 2); mg["t"] = Math.Round(mt, 2);
        mg["r"] = Math.Round(mr, 2); mg["b"] = Math.Round(mb, 2);
        return new Dictionary<string, object> {
            { "added", name }, { "slide", a.Int("slide", 0) },
            { "textAfter", Clip(shown, 90) },
            { "font", rb },
            { "margins", mg },
            { "fits", fits },
            { "needHeight", Math.Round(need, 1) },
            { "boxHeight", Math.Round(boxH, 1) },
            { "note", fits
                ? "render the slide to check placement; the box is reported as fitting by the text-capacity estimate"
                : "text needs about " + Math.Round(need, 0) + "pt in a " + Math.Round(boxH, 0) + "pt box - enlarge -H, drop -Size or shorten the text" }
        };
    }

    private static object ImageCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        string path = a.Need("path");
        if (!File.Exists(path)) throw new Fail("BAD_ARGS", "image not found: " + path);
        double W = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double H = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        double w = a.Dbl("w", 0), h = a.Dbl("h", 0);
        double l = a.Dbl("l", -1), t = a.Dbl("t", -1);
        if (l < 0 && w > 0) l = (W - w) / 2;   // default: centered
        if (t < 0 && h > 0) t = (H - h) / 2;
        if (l < 0) l = W * 0.1;
        if (t < 0) t = H * 0.1;
        // v1.42: -Fit cover|contain. Without it a picture is squeezed into whatever -W/-H says
        // (a 1728x985 photo asked to fill 480x540 came out visibly stretched), so callers had to
        // pre-crop the file with an external tool first. cover pre-crops here, contain letterboxes.
        string fit = a.Str("fit", null);
        string fitMode = null;
        if (fit != null && fit.Trim().Length > 0)
        {
            fitMode = fit.Trim().ToLowerInvariant();
            if (fitMode != "cover" && fitMode != "contain")
                throw new Fail("BAD_ARGS", "image -Fit must be cover or contain (got \"" + fit + "\")");
            if (w <= 0 && h <= 0) throw new Fail("BAD_ARGS", "image -Fit needs -W and/or -H to know the target box");
            double srcW, srcH;
            try
            {
                using (Image probe = Image.FromFile(path)) { srcW = probe.Width; srcH = probe.Height; }
            }
            catch (Exception e) { throw new Fail("BAD_ARGS", "cannot read the picture size of " + path + ": " + Clean(e.Message)); }
            if (srcW <= 0 || srcH <= 0) throw new Fail("BAD_ARGS", "the picture reports a zero size: " + path);
            if (w <= 0) w = h * srcW / srcH;
            if (h <= 0) h = w * srcH / srcW;
            if (fitMode == "cover")
            {
                // crop the source to the box aspect, then the box- sized insert has no stretch left
                path = PreCropToAspect(path, w / Math.Max(h, 1), 0.5, 0.5);
            }
            else
            {
                double scale = Math.Min(w / srcW, h / srcH);
                double nw = srcW * scale, nh = srcH * scale;
                l = l + (w - nw) / 2;
                t = t + (h - nh) / 2;
                w = nw;
                h = nh;
            }
        }
        object wArg = w > 0 ? (object)(float)w : Type.Missing;
        object hArg = h > 0 ? (object)(float)h : Type.Missing;
        // AddPicture refuses a non-ASCII path (this machine's work folder alone contains
        // Chinese: 0x800C0005 / "Illegal characters in path"), so insert through an ASCII copy.
        string insertPath = AsciiTempCopy(path);
        dynamic pic;
        try { pic = slide.Shapes.AddPicture(insertPath, 0, -1, (float)l, (float)t, wArg, hArg); }
        catch (COMException e) { throw new Fail("COM_ERROR", "AddPicture failed: " + Clean(e.Message) + " (if the file is encrypted, open it once in WPS or decrypt first)"); }
        finally { TryDelete(insertPath); }
        string name = Convert.ToString(TryGet(() => (object)pic.Name, ""), CultureInfo.InvariantCulture);
        double fw = Convert.ToDouble(TryGet(() => (object)pic.Width, (object)0.0), CultureInfo.InvariantCulture);
        double fh = Convert.ToDouble(TryGet(() => (object)pic.Height, (object)0.0), CultureInfo.InvariantCulture);
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["added"] = name;
        r["slide"] = a.Int("slide", 0);
        r["size"] = new Dictionary<string, object> { { "w", Math.Round(fw, 1) }, { "h", Math.Round(fh, 1) } };
        if (fitMode != null) r["fit"] = fitMode;
        if (fw < W * 0.2) r["note"] = "picture occupies less than 20% of the slide width - check with render whether its lettering is still readable";
        return r;
    }

    private static object TableCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        // data: -Data <json file> {"rows":[["h1","h2"],[...]]} or inline -DataFile
        string dataFile = a.Str("dataFile", a.Str("data", null));
        if (dataFile == null) throw new Fail("BAD_ARGS", "table needs -Data <json file with {\"rows\":[[..]]}>");
        if (!File.Exists(dataFile)) throw new Fail("BAD_ARGS", "data file not found: " + dataFile);
        Bag data = new Bag(Json.Parse(File.ReadAllText(dataFile, Encoding.UTF8)));
        List<object> rows = data.List("rows");
        if (rows.Count < 1) throw new Fail("BAD_ARGS", "\"rows\" must have at least one row");
        int cols = 0;
        foreach (object row in rows) cols = Math.Max(cols, ((List<object>)row).Count);
        if (cols < 1) throw new Fail("BAD_ARGS", "table needs at least one column");

        double W = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double H = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        string deckFont = DeckTheme.Load(p).Font;
        double l = a.Dbl("l", W * 0.05), t = a.Dbl("t", H * 0.62), w = a.Dbl("w", W * 0.90), h = a.Dbl("h", Math.Min(H * 0.32, 34 * rows.Count));
        dynamic table = slide.Shapes.AddTable(rows.Count, cols, (float)l, (float)t, (float)w, (float)h).Table;
        for (int ri = 0; ri < rows.Count; ri++)
        {
            List<object> row = (List<object>)rows[ri];
            for (int ci = 0; ci < row.Count && ci < cols; ci++)
            {
                dynamic cell = table.Cell(ri + 1, ci + 1);
                string v = row[ci] == null ? "" : Convert.ToString(row[ci], CultureInfo.InvariantCulture);
                dynamic cr = cell.Shape.TextFrame.TextRange;
                cr.Text = v.Replace("\\n", "\n");
                bool header = ri == 0 && a.Flag("headerRow", true);
                try { cr.Font.Size = (float)a.Dbl("size", header ? 15 : 13); } catch (Exception) { }
                try
                {
                    cr.Font.Name = deckFont;
                    cr.Font.NameFarEast = deckFont;
                }
                catch (Exception) { }
                if (header)
                {
                    try { cr.Font.Bold = -1; } catch (Exception) { }
                    try { cr.Font.Color.RGB = ColorOf("#FFFFFF", 0); } catch (Exception) { }
                }
            }
        }
        string name = Convert.ToString(TryGet(() => (object)table.Parent.Name, ""), CultureInfo.InvariantCulture);
        return new Dictionary<string, object> {
            { "added", name }, { "slide", a.Int("slide", 0) },
            { "rows", rows.Count }, { "cols", cols },
            { "note", "render the slide to check the table fits (too many rows -> shrink -Size or split the table)" }
        };
    }

    private static object ShapeCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        string action = a.Str("action", "add").ToLowerInvariant();
        if (action == "delete")
        {
            string name = a.Need("name");
            int count = 0;
            try { count = (int)slide.Shapes.Count; }
            catch (Exception) { }
            dynamic target = null;
            for (int k = 1; k <= count; k++)
            {
                dynamic cand = slide.Shapes.Item(k);
                if (string.Equals(Convert.ToString(TryGet(() => (object)cand.Name, ""), CultureInfo.InvariantCulture), name, StringComparison.OrdinalIgnoreCase))
                { target = cand; break; }
            }
            if (target == null) throw new Fail("BAD_ARGS", "no shape named \"" + name + "\" on that slide");
            target.Delete();
            return new Dictionary<string, object> { { "deleted", name }, { "slide", a.Int("slide", 0) } };
        }
        if (action != "add") throw new Fail("BAD_ARGS", "shape -Action must be add|delete");

        string type = a.Str("type", "rect").ToLowerInvariant();
        int auto;
        if (type == "rect" || type == "\u77e9\u5f62") auto = 1;                 // msoShapeRectangle
        else if (type == "roundrect" || type == "\u5706\u89d2\u77e9\u5f62") auto = 5;  // msoShapeRoundedRectangle
        else if (type == "ellipse" || type == "\u692d\u5706" || type == "oval") auto = 9; // msoShapeOval
        else if (type == "line" || type == "\u76f4\u7ebf")
            throw new Fail("BAD_ARGS", "there is no line shape: draw a divider with -Type rect and a small -H (2-4 pt), e.g. -Type rect -L 80 -T 200 -W 800 -H 3 -Fill #EDA103");
        else throw new Fail("BAD_ARGS", "unknown shape type \"" + type + "\"; use rect|roundrect|ellipse");

        double W = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double H = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        double l = a.Dbl("l", W * 0.35), t = a.Dbl("t", H * 0.4), w = a.Dbl("w", W * 0.3), h = a.Dbl("h", H * 0.2);
        dynamic shp = slide.Shapes.AddShape(auto, (float)l, (float)t, (float)w, (float)h);
        string fill = a.Str("fill", null), line = a.Str("line", null);
        if (fill != null) { try { shp.Fill.Solid(); shp.Fill.ForeColor.RGB = ColorOf(fill, 0xFFFFFF); } catch (Exception) { } }   // v1.40: Solid() last resets the colour to white on WPS, so turn the fill on first
        if (line != null) { try { shp.Line.ForeColor.RGB = ColorOf(line, 0); } catch (Exception) { } }
        string text = a.Str("text", null);
        if (text != null)
        {
            object[] frame = PinFrame((object)shp);   // v1.41: text write must not shrink the shape
            shp.TextFrame.TextRange.Text = NormalizeParagraphs(text);
            ApplyFont(shp.TextFrame.TextRange, a);
            RestoreFrame((object)shp, frame);
        }
        string wantName = a.Str("name", null);
        if (wantName != null && wantName.Length > 0) { try { shp.Name = wantName; } catch (Exception) { } }
        string addedName = Convert.ToString(TryGet(() => (object)shp.Name, ""), CultureInfo.InvariantCulture);
        return new Dictionary<string, object> { { "added", addedName }, { "slide", a.Int("slide", 0) }, { "type", type } };
    }

    // ------------------------------------------------------------ format / notes / view

    private static object FormatCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        dynamic sh = ResolveShape(slide, a, "shape", "shapeIdx", true);
        string text = ShapeText(sh);
        if (text.Length == 0) throw new Fail("BAD_ARGS", "that shape has no text; format only works on text shapes (use textbox first)");
        object[] frame = PinFrame((object)sh);   // v1.41: applying a font re-fits the frame on WPS; keep the box
        ApplyFont(sh.TextFrame.TextRange, a);
        string fill = a.Str("fill", null);
        if (fill != null) { try { sh.Fill.Solid(); sh.Fill.ForeColor.RGB = ColorOf(fill, 0xFFFFFF); } catch (Exception) { } }   // v1.40: same order fix as shape add
        RestoreFrame((object)sh, frame);
        return new Dictionary<string, object> {
            { "slide", a.Int("slide", 0) },
            { "shape", Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture) },
            { "readBack", new Dictionary<string, object> {
                { "font", Convert.ToString(TryGet(() => (object)sh.TextFrame.TextRange.Font.Name, ""), CultureInfo.InvariantCulture) },
                { "fontFarEast", Convert.ToString(TryGet(() => (object)sh.TextFrame.TextRange.Font.NameFarEast, ""), CultureInfo.InvariantCulture) },
                { "size", TryGet(() => (object)sh.TextFrame.TextRange.Font.Size, null) },
                { "bold", TryGet(() => (object)sh.TextFrame.TextRange.Font.Bold, null) },
                { "h", Math.Round(Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture), 1) }
            } }
        };
    }

    /// <summary>Unify the font of every run in the deck - groups and table cells included.
    /// Fonts only: colour, size, bold, alignment and geometry are left exactly as they are.</summary>
    private sealed class FontSweep
    {
        public string Font;
        public int Shapes;
        public int Failed;
        public int Groups;
        public int Tables;
        public List<object> Samples = new List<object>();
    }

    private static object FontCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string font = a.Str("font", null);
        if (font == null || font.Length == 0) throw new Fail("BAD_ARGS", "font needs -Font <name> (e.g. -Font \u5b8b\u4f53)");
        int n = 0;
        try { n = (int)p.Slides.Count; } catch (Exception) { }
        int from = a.Int("from", 1), to = a.Int("to", 0);
        if (from < 1) from = 1;
        if (to <= 0 || to > n) to = n;
        FontSweep sw = new FontSweep();
        sw.Font = font;
        for (int k = from; k <= to; k++)
        {
            dynamic s = null;
            try { s = p.Slides.Item(k); } catch (Exception) { sw.Failed++; continue; }
            int cnt = 0;
            try { cnt = (int)s.Shapes.Count; } catch (Exception) { continue; }
            for (int i = 1; i <= cnt; i++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(i); } catch (Exception) { continue; }
                FontDeep(sh, k, sw);
            }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["font"] = font;
        r["from"] = from;
        r["to"] = to;
        r["shapes"] = sw.Shapes;
        r["groups"] = sw.Groups;
        r["tables"] = sw.Tables;
        r["failed"] = sw.Failed;
        r["samples"] = sw.Samples;
        return r;
    }

    private static void FontDeep(dynamic sh, int slideNo, FontSweep sw)
    {
        int type = 1;
        try { type = Convert.ToInt32(TryGet(() => (object)sh.Type, 1), CultureInfo.InvariantCulture); } catch (Exception) { }
        if (type == 6)
        {
            sw.Groups++;
            int gc = 0;
            try { gc = (int)sh.GroupItems.Count; } catch (Exception) { sw.Failed++; return; }
            for (int j = 1; j <= gc; j++)
            {
                dynamic g = null;
                try { g = sh.GroupItems.Item(j); } catch (Exception) { sw.Failed++; continue; }
                FontDeep(g, slideNo, sw);
            }
            return;
        }
        if (type == 19)
        {
            sw.Tables++;
            int rows = 0, cols = 0;
            try { rows = (int)sh.Table.Rows.Count; cols = (int)sh.Table.Columns.Count; } catch (Exception) { sw.Failed++; return; }
            int cells = 0;
            for (int r = 1; r <= rows; r++)
            {
                for (int c = 1; c <= cols; c++)
                {
                    try
                    {
                        dynamic cr = sh.Table.Cell(r, c).Shape.TextFrame.TextRange;
                        cr.Font.Name = sw.Font;
                        try { cr.Font.NameFarEast = sw.Font; } catch (Exception) { }
                        cells++;
                    }
                    catch (Exception) { sw.Failed++; }
                }
            }
            if (cells > 0)
            {
                sw.Shapes++;
                if (sw.Samples.Count < 12)
                    sw.Samples.Add(new Dictionary<string, object> {
                        { "slide", slideNo },
                        { "shape", Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture) },
                        { "cells", cells }
                    });
            }
            return;
        }
        string text = ShapeText(sh);
        if (text == null || text.Length == 0) return;
        // v1.43: WPS re-fits a text frame whenever the run font is rewritten, which shrank the
        // frame to the text height (a 330pt body box became 85.6pt, a 60pt cover title 36.3pt).
        // Pin the geometry across the write, exactly like text/textbox/format do.
        object[] geo = null;
        try { geo = PinFrame((object)sh); } catch (Exception) { }
        try
        {
            dynamic tr = sh.TextFrame.TextRange;
            tr.Font.Name = sw.Font;
            try { tr.Font.NameFarEast = sw.Font; } catch (Exception) { }
            sw.Shapes++;
            if (sw.Samples.Count < 12)
                sw.Samples.Add(new Dictionary<string, object> {
                    { "slide", slideNo },
                    { "shape", Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture) },
                    { "chars", text.Length }
                });
        }
        catch (Exception) { sw.Failed++; }
        finally
        {
            if (geo != null)
            {
                try { RestoreFrame((object)sh, geo); } catch (Exception) { }
            }
        }
    }

    /// <summary>v1.39 (P0-2): resolve the notes body. A page created with the blank layout has no
    /// notes body placeholder (WPS then throws 0x800A0009 "value out of range" when writing
    /// Placeholders(2)), so fall back to a textbox named "woc-notes" and create it on demand.
    /// The named textbox is always preferred, so a second write reuses the box instead of stacking
    /// new ones.  <paramref name="forceTextbox"/> skips placeholders entirely: the caller uses it
    /// after a placeholder write failed, to retry on the fallback box.
    /// Returns null when nothing exists yet; <paramref name="err"/> is set only for a real
    /// NotesPage access failure, which is what NOTES_UNAVAILABLE reports.</summary>
    private static dynamic NotesShape(dynamic slide, bool create, bool forceTextbox, out string mode, out string err)
    {
        mode = null;
        err = null;
        dynamic page = null;
        try { page = slide.NotesPage; }
        catch (Exception e) { err = "Slide.NotesPage failed: " + Clean(e.Message); return null; }
        int count = 0;
        try { count = (int)page.Shapes.Count; }
        catch (Exception e) { err = "NotesPage.Shapes.Count failed: " + Clean(e.Message); return null; }
        dynamic named = null;
        dynamic body = null;
        dynamic textish = null;
        double imgL = 0, imgT = 0, imgW = 0, imgH = 0;
        double bodyL = 0, bodyT = 0, bodyW = 0, bodyH = 0;
        for (int k = 1; k <= count; k++)
        {
            dynamic sh = null;
            try { sh = page.Shapes.Item(k); }
            catch (Exception) { continue; }
            string nm = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
            if (string.Equals(nm, "woc-notes", StringComparison.OrdinalIgnoreCase)) named = sh;
            int ph = PlaceholderTypeOf(sh);
            if (ph == 2 && body == null)   // ppPlaceholderBody: the canonical notes body
            {
                body = sh;
                bodyL = Convert.ToDouble(TryGet(() => (object)sh.Left, (object)0.0), CultureInfo.InvariantCulture);
                bodyT = Convert.ToDouble(TryGet(() => (object)sh.Top, (object)0.0), CultureInfo.InvariantCulture);
                bodyW = Convert.ToDouble(TryGet(() => (object)sh.Width, (object)0.0), CultureInfo.InvariantCulture);
                bodyH = Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture);
            }
            bool slideImage = (ph >= 9 && ph <= 11) || ph == 18 || (ph >= 13 && ph <= 16);
            if (slideImage && ph == 9)   // ppPlaceholderBitmap: place the fallback box below it
            {
                imgL = Convert.ToDouble(TryGet(() => (object)sh.Left, (object)0.0), CultureInfo.InvariantCulture);
                imgT = Convert.ToDouble(TryGet(() => (object)sh.Top, (object)0.0), CultureInfo.InvariantCulture);
                imgW = Convert.ToDouble(TryGet(() => (object)sh.Width, (object)0.0), CultureInfo.InvariantCulture);
                imgH = Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture);
            }
            bool hasTf = false;
            try { hasTf = (int)sh.HasTextFrame != 0; } catch (Exception) { }
            if (textish == null && hasTf && !slideImage && ph != 2) textish = sh;
        }
        if (named != null) { mode = "textbox"; return named; }
        if (!forceTextbox)
        {
            if (body != null) { mode = "placeholder"; return body; }
            if (textish != null) { mode = "placeholder"; return textish; }
        }
        if (!create) return null;

        // No usable notes body: build the fallback text box.  Coordinates are points on the notes
        // page - prefer the body placeholder's box (a placeholder that exists but rejects text),
        // else sit below the slide-image placeholder, else a sane lower-left area.  Then clamp the
        // box inside the page (a large slide-image placeholder can push it off the bottom edge).
        double pw2 = 0, ph2 = 0;
        try { pw2 = Convert.ToDouble(TryGet(() => (object)page.PageSetup.SlideWidth, (object)0.0), CultureInfo.InvariantCulture); } catch (Exception) { }
        try { ph2 = Convert.ToDouble(TryGet(() => (object)page.PageSetup.SlideHeight, (object)0.0), CultureInfo.InvariantCulture); } catch (Exception) { }
        double nl = 48, nt = 60, nw = 500, nh = 160;
        if (bodyW > 100)
        {
            nl = bodyL;
            nt = bodyT;
            nw = bodyW;
            nh = bodyH > 80 ? bodyH : 160;
        }
        else if (imgH > 0)
        {
            nl = imgL > 0 ? imgL : 48;
            nt = imgT + imgH + 24;
            nw = imgW > 100 ? imgW : 500;
            nh = 160;
        }
        else if (pw2 > 100 && ph2 > 100)
        {
            nl = pw2 * 0.06;
            nt = ph2 * 0.60;
            nw = pw2 * 0.88;
            nh = ph2 * 0.32;
        }
        if (pw2 > 100 && ph2 > 100)
        {
            if (nh > ph2 - 24) nh = ph2 - 24;
            if (nl < 12) nl = 12;
            if (nt < 12) nt = 12;
            if (nl + nw > pw2 - 12) nw = Math.Max(160, pw2 - 12 - nl);
            if (nt + nh > ph2 - 12) nt = Math.Max(12, ph2 - 12 - nh);
        }
        try
        {
            dynamic tb = page.Shapes.AddTextbox(1, (float)nl, (float)nt, (float)nw, (float)nh);
            try { tb.Name = "woc-notes"; } catch (Exception) { }
            try { tb.TextFrame.WordWrap = -1; } catch (Exception) { }
            try
            {
                tb.TextFrame.MarginLeft = 0f; tb.TextFrame.MarginRight = 0f;
                tb.TextFrame.MarginTop = 0f; tb.TextFrame.MarginBottom = 0f;
            }
            catch (Exception) { }
            mode = "textbox";
            return tb;
        }
        catch (Exception e)
        {
            err = "NotesPage.Shapes.AddTextbox failed: " + Clean(e.Message);
            return null;
        }
    }

    private static Dictionary<string, object> NotesResult(string mode, string text, bool cleared, bool existed)
    {
        Dictionary<string, object> n = new Dictionary<string, object>();
        n["mode"] = mode;
        n["text"] = text == null ? "" : text;
        n["cleared"] = cleared;
        n["existed"] = existed;
        return n;
    }

    private static object NotesCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        int slideNo = a.Int("slide", 0);
        dynamic slide = SlideAt(p, slideNo);
        bool clear = a.Flag("clear", false);
        // No -Text/-TextFile and no -Clear: list the current notes (read-only).
        bool read = !clear && !a.Has("text") && !a.Has("textFile");
        string mode = null, err = null;
        dynamic sh = NotesShape(slide, !clear && !read, false, out mode, out err);
        if (clear)
        {
            if (err != null) throw new Fail("NOTES_UNAVAILABLE", "could not clear notes on slide " + slideNo + ": " + err + " (tried the NotesPage body placeholder and the woc-notes textbox)");
            if (sh == null)
                return new Dictionary<string, object> {
                    { "slide", slideNo }, { "notes", NotesResult("none", "", false, false) },
                    { "note", "this slide had no notes content: nothing to clear (ok)" }
                };
            try { sh.TextFrame.TextRange.Text = ""; }
            catch (Exception e) { throw new Fail("NOTES_UNAVAILABLE", "found the notes body (" + mode + ") but could not clear it: " + Clean(e.Message)); }
            return new Dictionary<string, object> {
                { "slide", slideNo }, { "notes", NotesResult(mode, "", true, true) },
                { "note", "notes cleared" }
            };
        }
        if (sh == null)
        {
            // v1.39: reading notes on a slide that never had any is not an error - report empty.
            if (read)
                return new Dictionary<string, object> {
                    { "slide", slideNo }, { "notes", NotesResult("none", "", false, false) },
                    { "note", "this slide has no notes content (no NotesPage body placeholder and no woc-notes textbox)" }
                };
            // create=true was already requested above, so a null here means the notes page is
            // unreadable or AddTextbox failed - that is the hard, code-carrying failure.
            throw new Fail("NOTES_UNAVAILABLE", "could not " + (read ? "read" : "write") + " notes on slide " + slideNo + ": "
                + (err == null ? "no notes body placeholder and the woc-notes textbox could not be created" : err)
                + " (tried NotesPage.Shapes placeholders and AddTextbox)");
        }
        if (read)
        {
            string cur = ShapeText(sh);
            return new Dictionary<string, object> {
                { "slide", slideNo }, { "notes", NotesResult(mode, cur, false, true) },
                { "note", "current notes text (mode: " + mode + ")" }
            };
        }
        string text = TextFrom(a);
        string writeErr = null;
        try { sh.TextFrame.TextRange.Text = text; }
        catch (Exception e) { writeErr = Clean(e.Message); }
        if (writeErr != null)
        {
            // v1.39 (P0-2): the resolved placeholder exists but refuses text (blank-layout notes
            // page on WPS: 0x800A0009).  Retry on the woc-notes fallback box, which NotesShape
            // creates inside the body box when the placeholder exists but is unusable.
            if (mode == "textbox")
                throw new Fail("NOTES_UNAVAILABLE", "found the notes textbox (textbox) but could not write it: " + writeErr);
            string mode2 = null, err2 = null;
            dynamic box = NotesShape(slide, true, true, out mode2, out err2);
            if (box == null)
                throw new Fail("NOTES_UNAVAILABLE", "found the notes body (" + mode + ") but could not write it: " + writeErr
                    + "; the woc-notes fallback textbox could not be created either: "
                    + (err2 == null ? "no notes body placeholder on this notes page" : err2)
                    + " (tried NotesPage.Shapes placeholders and AddTextbox)");
            try { box.TextFrame.TextRange.Text = text; }
            catch (Exception e)
            {
                throw new Fail("NOTES_UNAVAILABLE", "found the notes body (" + mode + ") but could not write it: " + writeErr
                    + "; the woc-notes fallback textbox also refused the text: " + Clean(e.Message));
            }
            sh = box;
            mode = mode2;
        }
        string after = ShapeText(sh);
        return new Dictionary<string, object> {
            { "slide", slideNo }, { "notes", NotesResult(mode, after, false, true) },
            { "notesAfter", Clip(after, 90) },
            { "note", "notes stored in the " + mode + "; save the deck with save to keep them" }
        };
    }

    private static object ViewCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic app = App(false, false);
        int slide = a.Int("slide", 0);
        dynamic win = TryGet(() => (object)app.ActiveWindow, null) as object;
        if (win == null) throw new Fail("BAD_ARGS", "no active window; open the deck with -Show first");
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        if (slide < 1 || slide > n) throw new Fail("BAD_ARGS", "slide out of range");
        try { win.GotoSlide(slide); }
        catch (Exception) { try { win.View.GotoSlide(slide); } catch (Exception e) { throw new Fail("COM_ERROR", "GotoSlide failed: " + Clean(e.Message)); } }
        return new Dictionary<string, object> { { "showing", slide } };
    }

    // ------------------------------------------------------------ render (clipboard EMF -> PNG)

    private static object RenderPres(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string outDir = a.Need("out");
        Directory.CreateDirectory(outDir);
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        int from = Math.Max(1, a.Int("from", 1));
        int to = a.Int("to", 0);
        if (to <= 0 || to > n) to = n;
        if (from > to) throw new Fail("BAD_ARGS", "-From " + from + " > last slide " + to);
        bool overview = a.Flag("overview", false);
        int width = a.Int("width", 1100);
        if (overview) return RenderOverview(p, outDir, from, to, width);
        if (to - from + 1 > 4) throw new Fail("BAD_ARGS", "render at most 4 slides per call (got " + (to - from + 1) + "); use -Overview to see many slides at once, or page through with -From/-To");
        // v1.39 (P1-2): rasterise the clipboard EMF at 2x and downscale with HighQualityBicubic, so
        // small type on a dark background does not pick up the 1px bright edge of a one-pass GDI
        // rasterisation.  -NoSupersample (request supersample:false) keeps the one-pass path bit for bit.
        bool supersample = a.Flag("supersample", true) && !a.Flag("noSupersample", false);
        int outW = Math.Max(320, Math.Min(2400, width));   // same output width legacy render produced
        int rasterW = supersample ? Math.Min(4000, outW * 2) : outW;
        double factor = outW > 0 ? (double)rasterW / outW : 1.0;
        double smallest = 0;   // smallest font size seen on the rendered slides (0 = unknown/none)

        List<object> files = new List<object>();
        // v1.32: Slide.Copy() overwrites the machine-wide clipboard, so the user's content is saved
        // once for the whole call and put back at the end (helper/shared/ClipboardKeeper.cs).
        using (ClipboardKeeper.Keep())
        {
            for (int k = from; k <= to; k++)
            {
                dynamic slide = p.Slides.Item(k);
                Bitmap bmp;
                {
                    IDisposable clip = WocLocks.Clipboard(20000);
                    if (clip == null) throw new Fail("BUSY", "the system clipboard is busy (another render is running); retry in a moment");
                    try
                    {
                        slide.Copy();
                        ClipboardKeeper.Sync();
                        Thread.Sleep(250);
                        double ratio = 0;
                        Bitmap raw = ClipboardBitmap(rasterW, supersample ? 4000 : 2400, out ratio);
                        if (raw != null && supersample)
                        {
                            int outH = Math.Max(1, (int)Math.Round(outW / ratio));
                            bmp = DownscaleBitmap(raw, outW, outH);
                        }
                        else bmp = raw;
                    }
                    finally { clip.Dispose(); }
                }
                if (bmp == null)
                    throw new Fail("COM_ERROR", "could not get slide " + k + " as an image from the clipboard (is WPS showing a dialog?)");
                double minFont = SmallestFontOnSlide(slide);
                if (minFont > 0 && (smallest <= 0 || minFont < smallest)) smallest = minFont;
                string png = Path.Combine(outDir, "slide-" + k.ToString(CultureInfo.InvariantCulture) + ".png");
                bmp.Save(png, ImageFormat.Png);
                bmp.Dispose();
                files.Add(png);
            }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["slides"] = files;
        Dictionary<string, object> ss = new Dictionary<string, object>();
        ss["enabled"] = supersample;
        ss["factor"] = Math.Round(factor, 2);
        ss["rasterWidth"] = rasterW;
        ss["outputWidth"] = outW;
        r["supersampled"] = ss;
        r["width"] = outW;
        if (smallest > 0)
        {
            r["smallestFont"] = Math.Round(smallest, 1);
            if (smallest < 15)
                r["artifactHint"] = "small text (" + Math.Round(smallest, 1) + " pt) may show a 1px bright edge / soft halo in this PNG;"
                    + " if only the small type looks fuzzy while larger text on the same slide is crisp, it is a rasterisation artefact -"
                    + " do not change colours or text effects because of it; confirm with text/format read-back or re-render at >=20 pt";
        }
        r["note"] = "PNG files are written by the helper process (plaintext); verify with the rendered image, not by trusting the command";
        return r;
    }

    /// <summary>Render up to 24 slides as 2x3 contact sheets with page numbers.</summary>
    private static object RenderOverview(dynamic p, string outDir, int from, int to, int width)
    {
        if (to - from + 1 > 24) throw new Fail("BAD_ARGS", "overview covers at most 24 slides per call; page through with -From/-To");
        int cellW = Math.Max(320, Math.Min(720, width / 2));
        List<object> sheets = new List<object>();
        const int perSheet = 6;
        // v1.32: same clipboard etiquette as render - save the user's content once, put it back at the end.
        using (ClipboardKeeper.Keep())
        {
        for (int start = from; start <= to; start += perSheet)
        {
            int end = Math.Min(to, start + perSheet - 1);
            List<int> indexes = new List<int>();
            List<Bitmap> cells = new List<Bitmap>();
            double ratio = 0.5625;
            for (int k = start; k <= end; k++)
            {
                dynamic slide = p.Slides.Item(k);
            Bitmap bmp;
            {
                IDisposable clip = WocLocks.Clipboard(20000);
                if (clip == null) throw new Fail("BUSY", "the system clipboard is busy (another render is running); retry in a moment");
                try
                {
                    slide.Copy();
                    ClipboardKeeper.Sync();
                    Thread.Sleep(220);
                    bmp = ClipboardBitmap(cellW);
                }
                finally { clip.Dispose(); }
            }
                if (bmp == null) throw new Fail("COM_ERROR", "could not get slide " + k + " as an image from the clipboard");
                cells.Add(bmp);
                indexes.Add(k);
                ratio = (double)bmp.Width / bmp.Height;
            }
            int cellH = (int)Math.Round(cellW / ratio);
            int pad = 18, label = 26, cols = 2;
            int rows = (cells.Count + cols - 1) / cols;
            int sheetW = cols * cellW + (cols + 1) * pad;
            int sheetH = rows * (cellH + label) + (rows + 1) * pad;
            string path = Path.Combine(outDir, "overview-" + start.ToString(CultureInfo.InvariantCulture) + "-" + end.ToString(CultureInfo.InvariantCulture) + ".png");
            using (Bitmap sheet = new Bitmap(sheetW, sheetH))
            using (Graphics g = Graphics.FromImage(sheet))
            using (Font f = new Font("\u5fae\u8f6f\u96c5\u9ed1", 12f))
            using (SolidBrush txt = new SolidBrush(Color.FromArgb(60, 60, 60)))
            using (Pen border = new Pen(Color.FromArgb(205, 205, 205)))
            {
                g.Clear(Color.FromArgb(246, 246, 246));
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
                for (int k = 0; k < cells.Count; k++)
                {
                    int col = k % cols, row = k / cols;
                    int x = pad + col * (cellW + pad);
                    int y = pad + row * (cellH + label + pad);
                    g.DrawString("\u7b2c " + indexes[k] + " \u9875", f, txt, x, y);
                    g.DrawImage(cells[k], x, y + label, cellW, cellH);
                    g.DrawRectangle(border, x, y + label, cellW, cellH);
                }
                sheet.Save(path, ImageFormat.Png);
            }
            foreach (Bitmap b in cells) b.Dispose();
            sheets.Add(path);
        }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["overview"] = sheets;
        r["slides"] = to - from + 1;
        r["note"] = "one image per 6 slides with page numbers; check overflow, misalignment and empty areas before saving";
        return r;
    }

    /// <summary>Bitmap of the slide currently on the clipboard (EMF preferred).</summary>
    private static Bitmap ClipboardBitmap(int targetWidth)
    {
        double ratio;
        return ClipboardBitmap(targetWidth, 2400, out ratio);
    }

    /// <summary>v1.39: as before, but with an explicit raster cap and the source aspect ratio
    /// reported through <paramref name="ratioOut"/>, so the caller can supersample and then
    /// downscale to exactly the size the old one-pass render produced.</summary>
    private static Bitmap ClipboardBitmap(int targetWidth, int maxWidth, out double ratioOut)
    {
        ratioOut = 0;
        for (int attempt = 0; attempt < 6; attempt++)
        {
            Bitmap result = null;
            // EMF via raw Win32: Clipboard.GetData("EnhancedMetafile") crashes some hosts
            // (access violation observed on this machine family when WPS holds the source);
            // GetClipboardData + CopyEnhMetaFile is the safe route.
            try
            {
                if (OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        if (IsClipboardFormatAvailable(14)) // CF_ENHMETAFILE
                        {
                            IntPtr src = GetClipboardData(14);
                            if (src != IntPtr.Zero)
                            {
                                IntPtr own = CopyEnhMetaFile(src, IntPtr.Zero);
                                if (own != IntPtr.Zero)
                                {
                                    using (Metafile emf = new Metafile(own, false))
                                    {
                                        double ratio = emf.Height <= 0 ? 0.5625 : (double)emf.Width / emf.Height;
                                        int w = Math.Max(320, Math.Min(maxWidth, targetWidth));
                                        int h = Math.Max(1, (int)Math.Round(w / ratio));
                                        Bitmap bmp = new Bitmap(w, h);
                                        using (Graphics g = Graphics.FromImage(bmp))
                                        {
                                            g.Clear(Color.White);
                                            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                                            g.DrawImage(emf, 0, 0, w, h);
                                        }
                                        result = bmp;
                                        ratioOut = ratio;
                                    }
                                    DeleteEnhMetaFile(own);
                                }
                            }
                        }
                    }
                    finally { CloseClipboard(); }
                }
            }
            catch (Exception) { if (result != null) { result.Dispose(); result = null; } }
            if (result == null)
            {
                try
                {
                    if (Clipboard.ContainsImage())
                    {
                        Image raw = Clipboard.GetImage();
                        if (raw != null)
                        {
                            int w = Math.Max(320, Math.Min(maxWidth, targetWidth));
                            int h = Math.Max(1, (int)Math.Round((double)w * raw.Height / raw.Width));
                            Bitmap bmp = new Bitmap(w, h);
                            using (Graphics g = Graphics.FromImage(bmp))
                            {
                                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                                g.DrawImage(raw, 0, 0, w, h);
                            }
                            if (raw.Width > 0) ratioOut = (double)raw.Width / raw.Height;
                            raw.Dispose();
                            result = bmp;
                        }
                    }
                }
                catch (Exception) { }
            }
            if (result != null) return result;
            Thread.Sleep(200);
        }
        return null;
    }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);
    [DllImport("user32.dll")]
    private static extern bool CloseClipboard();
    [DllImport("user32.dll")]
    private static extern bool IsClipboardFormatAvailable(int format);
    [DllImport("user32.dll")]
    private static extern IntPtr GetClipboardData(int format);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CopyEnhMetaFile(IntPtr hemfSrc, IntPtr lpszFile);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteEnhMetaFile(IntPtr hemf);

    /// <summary>v1.39: HighQualityBicubic downscale of the supersampled slide raster.  Keeps the
    /// requested output size: the caller passes the exact width/height the old one-pass render
    /// produced (w from the EMF aspect ratio), so -Width semantics do not change.</summary>
    private static Bitmap DownscaleBitmap(Bitmap src, int targetWidth, int targetHeight)
    {
        if (src == null) return null;
        if (targetWidth < 1) targetWidth = 1;
        if (targetHeight < 1) targetHeight = 1;
        if (src.Width == targetWidth && src.Height == targetHeight) return src;
        Bitmap bmp = new Bitmap(targetWidth, targetHeight);
        using (Graphics g = Graphics.FromImage(bmp))
        {
            g.Clear(Color.White);
            g.CompositingQuality = System.Drawing.Drawing2D.CompositingQuality.HighQuality;
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.HighQuality;
            g.DrawImage(src, new Rectangle(0, 0, targetWidth, targetHeight),
                new Rectangle(0, 0, src.Width, src.Height), GraphicsUnit.Pixel);
        }
        src.Dispose();
        return bmp;
    }

    /// <summary>v1.39 (P1-2): smallest font size painted on a slide (0 = none / not readable).
    /// Groups and tables are walked; mixed-size text ranges report a non-positive size and are
    /// skipped, which is fine because the artifact hint is about the small uniform runs.</summary>
    private static double SmallestFontOnSlide(dynamic slide)
    {
        double min = 0;
        int sc = 0;
        try { sc = (int)slide.Shapes.Count; }
        catch (Exception) { }
        for (int j = 1; j <= sc; j++)
        {
            dynamic sh = null;
            try { sh = slide.Shapes.Item(j); }
            catch (Exception) { continue; }
            string nm = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
            if (IsTakeoverMark(nm)) continue;
            double f = SmallestFontOnShape(sh);
            if (f > 0 && (min <= 0 || f < min)) min = f;
        }
        return min;
    }

    private static double SmallestFontOnShape(dynamic sh)
    {
        double min = 0;
        int type = 0;
        try { type = (int)sh.Type; }
        catch (Exception) { }
        if (type == 6)   // msoGroup
        {
            int gc = 0;
            try { gc = (int)sh.GroupItems.Count; }
            catch (Exception) { }
            for (int k = 1; k <= gc; k++)
            {
                dynamic child = null;
                try { child = sh.GroupItems.Item(k); }
                catch (Exception) { continue; }
                double f = SmallestFontOnShape(child);
                if (f > 0 && (min <= 0 || f < min)) min = f;
            }
            return min;
        }
        if (type == 19)   // msoTable
        {
            int rows = 0, cols = 0;
            try { rows = (int)sh.Table.Rows.Count; }
            catch (Exception) { }
            try { cols = (int)sh.Table.Columns.Count; }
            catch (Exception) { }
            for (int r = 1; r <= rows; r++)
            {
                for (int c = 1; c <= cols; c++)
                {
                    double f = 0;
                    try { f = Convert.ToDouble(sh.Table.Cell(r, c).Shape.TextFrame.TextRange.Font.Size, CultureInfo.InvariantCulture); }
                    catch (Exception) { }
                    if (f > 0 && f < 500 && (min <= 0 || f < min)) min = f;
                }
            }
            return min;
        }
        try
        {
            if ((int)sh.HasTextFrame != 0)
            {
                string t = ShapeText(sh);
                if (t == null || t.Trim().Length == 0) return 0;
                double size = Convert.ToDouble(sh.TextFrame.TextRange.Font.Size, CultureInfo.InvariantCulture);
                if (size > 0 && size < 500) return size;
            }
        }
        catch (Exception) { }
        return 0;
    }

    // ------------------------------------------------------------ theme command

    /// <summary>v1.39 (P0-3): sample what this deck actually paints instead of reporting the
    /// template defaults.  Fills are area-weighted over the first N slides: very light fills are
    /// reported as surface, the heaviest dark area becomes primary and the most saturated distinct
    /// colour becomes accent.  Text colours are weighted by characters, fonts by shape count
    /// (title-ish shapes split from body).</summary>
    private static object DetectTheme(dynamic p, int pages)
    {
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        if (pages <= 0) pages = 20;
        if (n > 0 && pages > n) pages = n;
        DeckTheme fallback = DeckTheme.Load(p);
        Dictionary<int, double> fills = new Dictionary<int, double>();
        Dictionary<int, int> fillCount = new Dictionary<int, int>();
        Dictionary<int, double> textColours = new Dictionary<int, double>();
        Dictionary<string, int> titleFonts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        Dictionary<string, int> bodyFonts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        int shapesSeen = 0, fillsSampled = 0;
        for (int k = 1; k <= pages; k++)
        {
            dynamic s = null;
            try { s = p.Slides.Item(k); }
            catch (Exception) { continue; }
            int sc = 0;
            try { sc = (int)s.Shapes.Count; }
            catch (Exception) { }
            for (int j = 1; j <= sc; j++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(j); }
                catch (Exception) { continue; }
                string nm = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (IsTakeoverMark(nm)) continue;
                shapesSeen++;
                if (Convert.ToInt32(TryGet(() => (object)sh.Visible, (object)(-1)), CultureInfo.InvariantCulture) == 0) continue;
                object fillVisible = TryGet(() => (object)sh.Fill.Visible, null);
                object fillType = TryGet(() => (object)sh.Fill.Type, null);
                object fillRgb = TryGet(() => (object)sh.Fill.ForeColor.RGB, null);
                double trans = Convert.ToDouble(TryGet(() => (object)sh.Fill.Transparency, (object)0.0), CultureInfo.InvariantCulture);
                if (fillVisible != null && fillType != null && fillRgb != null
                    && Convert.ToInt32(fillVisible, CultureInfo.InvariantCulture) != 0
                    && Convert.ToInt32(fillType, CultureInfo.InvariantCulture) == 1   // msoFillSolid
                    && trans < 0.6)
                {
                    double bw = Convert.ToDouble(TryGet(() => (object)sh.Width, (object)0.0), CultureInfo.InvariantCulture);
                    double bh = Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture);
                    if (bw > 1 && bh > 1)
                    {
                        int ole = Convert.ToInt32(fillRgb, CultureInfo.InvariantCulture) & 0xFFFFFF;
                        double area = bw * bh;
                        if (fills.ContainsKey(ole)) fills[ole] += area; else fills[ole] = area;
                        if (fillCount.ContainsKey(ole)) fillCount[ole]++; else fillCount[ole] = 1;
                        fillsSampled++;
                    }
                }
                string txt = ShapeText(sh);
                if (txt != null && txt.Trim().Length > 0)
                {
                    object crgb = TryGet(() => (object)sh.TextFrame.TextRange.Font.Color.RGB, null);
                    if (crgb != null)
                    {
                        int ole = Convert.ToInt32(crgb, CultureInfo.InvariantCulture) & 0xFFFFFF;
                        double chars = Math.Max(1, txt.Trim().Length);
                        if (textColours.ContainsKey(ole)) textColours[ole] += chars; else textColours[ole] = chars;
                    }
                    string fname = Convert.ToString(TryGet(() => (object)sh.TextFrame.TextRange.Font.NameFarEast, null), CultureInfo.InvariantCulture);
                    if (fname == null || fname.Trim().Length == 0)
                        fname = Convert.ToString(TryGet(() => (object)sh.TextFrame.TextRange.Font.Name, ""), CultureInfo.InvariantCulture);
                    double fsize = Convert.ToDouble(TryGet(() => (object)sh.TextFrame.TextRange.Font.Size, (object)0.0), CultureInfo.InvariantCulture);
                    if (fname != null && fname.Trim().Length > 0)
                    {
                        bool isTitle = IsTitleShape(sh, nm) || fsize >= 26;
                        Dictionary<string, int> bucket = isTitle ? titleFonts : bodyFonts;
                        if (bucket.ContainsKey(fname)) bucket[fname]++; else bucket[fname] = 1;
                    }
                }
            }
        }

        double totalArea = 0;
        foreach (KeyValuePair<int, double> kv in fills) totalArea += kv.Value;
        int surfaceOle = -1, primaryOle = -1, accentOle = -1, textOle = -1;
        double surfaceArea = 0, primaryArea = 0, accentArea = 0;
        foreach (KeyValuePair<int, double> kv in fills)
        {
            if (RelativeLuminance(kv.Key) >= 0.85)
            {
                if (kv.Value > surfaceArea) { surfaceOle = kv.Key; surfaceArea = kv.Value; }
            }
            else if (kv.Value > primaryArea) { primaryOle = kv.Key; primaryArea = kv.Value; }
        }
        double accentSat = -1;
        if (primaryOle >= 0)
        {
            foreach (KeyValuePair<int, double> kv in fills)
            {
                if (kv.Key == primaryOle) continue;
                if (RelativeLuminance(kv.Key) >= 0.85) continue;
                if (OleDistance(kv.Key, primaryOle) < 60) continue;
                if (totalArea > 0 && kv.Value / totalArea < 0.005) continue;
                double sat = OleSaturation(kv.Key);
                if (sat < 0.20) continue;
                if (sat > accentSat + 0.001 || (Math.Abs(sat - accentSat) <= 0.001 && kv.Value > accentArea))
                { accentSat = sat; accentOle = kv.Key; accentArea = kv.Value; }
            }
        }
        if (accentOle < 0)   // no saturated accent: second heaviest dark area
        {
            double second = 0;
            foreach (KeyValuePair<int, double> kv in fills)
            {
                if (kv.Key == primaryOle) continue;
                if (RelativeLuminance(kv.Key) >= 0.85) continue;
                if (kv.Value > second) { second = kv.Value; accentOle = kv.Key; accentArea = kv.Value; }
            }
        }
        int anyTextOle = -1;
        double anyTextWeight = 0, textWeight = 0;
        foreach (KeyValuePair<int, double> kv in textColours)
        {
            if (kv.Value > anyTextWeight) { anyTextOle = kv.Key; anyTextWeight = kv.Value; }
            if (RelativeLuminance(kv.Key) >= 0.85) continue;   // white text is surface-side, not body ink
            if (kv.Value > textWeight) { textOle = kv.Key; textWeight = kv.Value; }
        }
        if (textOle < 0) textOle = anyTextOle;

        Dictionary<string, object> observed = new Dictionary<string, object>();
        observed["primary"] = DeckTheme.Hex(primaryOle >= 0 ? primaryOle : fallback.Primary);
        observed["accent"] = DeckTheme.Hex(accentOle >= 0 ? accentOle : fallback.Accent);
        observed["surface"] = DeckTheme.Hex(surfaceOle >= 0 ? surfaceOle : fallback.Surface);
        observed["textColor"] = DeckTheme.Hex(textOle >= 0 ? textOle : fallback.Text);
        observed["primaryShare"] = totalArea > 0 ? Math.Round(primaryArea / totalArea, 3) : 0.0;
        observed["accentShare"] = totalArea > 0 ? Math.Round(accentArea / totalArea, 3) : 0.0;
        observed["surfaceShare"] = totalArea > 0 ? Math.Round(surfaceArea / totalArea, 3) : 0.0;

        string titleFont = TopFont(titleFonts);
        string bodyFont = TopFont(bodyFonts);
        Dictionary<string, object> fonts = new Dictionary<string, object>();
        fonts["title"] = titleFont != null ? titleFont : (bodyFont != null ? bodyFont : (fallback.TitleFont != null ? fallback.TitleFont : fallback.Font));
        fonts["body"] = bodyFont != null ? bodyFont : (titleFont != null ? titleFont : fallback.Font);

        List<KeyValuePair<int, double>> ranked = new List<KeyValuePair<int, double>>(fills);
        ranked.Sort(delegate(KeyValuePair<int, double> x, KeyValuePair<int, double> y) { return y.Value.CompareTo(x.Value); });
        List<object> samples = new List<object>();
        for (int i = 0; i < ranked.Count && i < 8; i++)
        {
            int ole = ranked[i].Key;
            Dictionary<string, object> one = new Dictionary<string, object>();
            one["hex"] = DeckTheme.Hex(ole);
            one["area"] = Math.Round(ranked[i].Value, 0);
            one["count"] = fillCount.ContainsKey(ole) ? fillCount[ole] : 0;
            one["share"] = totalArea > 0 ? Math.Round(ranked[i].Value / totalArea, 3) : 0.0;
            one["role"] = ole == primaryOle ? "primary" : (ole == accentOle ? "accent" : (ole == surfaceOle ? "surface" : "other"));
            samples.Add(one);
        }
        List<object> fallbackKeys = new List<object>();
        if (primaryOle < 0) fallbackKeys.Add("primary");
        if (accentOle < 0) fallbackKeys.Add("accent");
        if (surfaceOle < 0) fallbackKeys.Add("surface");
        if (textOle < 0) fallbackKeys.Add("textColor");
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["path"] = ThemePath(p);
        r["detected"] = true;
        r["observedAvailable"] = true;
        r["observed"] = observed;
        r["fonts"] = fonts;
        r["samples"] = samples;
        r["slidesScanned"] = pages;
        r["shapesScanned"] = shapesSeen;
        r["fillsSampled"] = fillsSampled;
        if (pages < n) r["slidesTotal"] = n;
        if (fallbackKeys.Count > 0) r["fallbackKeys"] = fallbackKeys;
        r["note"] = "observed colours come from the shapes actually painted (area-weighted over the first "
            + pages + " slides), not from the theme file; white/very light fills are reported as surface."
            + " Use these values with theme -Set to make new pages match this deck.";
        return r;
    }

    private static bool IsTitleShape(dynamic sh, string name)
    {
        int ph = PlaceholderTypeOf(sh);
        if (ph == 1 || ph == 3) return true;   // ppPlaceholderTitle / ppPlaceholderCenterTitle
        return IsTitleShapeName(name);
    }

    private static bool IsTitleShapeName(string name)
    {
        if (name == null) return false;
        string nm = name.Trim().ToLowerInvariant();
        if (nm == "title" || nm == "sectiontitle" || nm.StartsWith("title")) return true;
        if (nm.Contains("\u6807\u9898")) return true;   // 标题
        return false;
    }

    private static string TopFont(Dictionary<string, int> counts)
    {
        string best = null;
        int bestCount = 0;
        foreach (KeyValuePair<string, int> kv in counts)
            if (kv.Value > bestCount) { best = kv.Key; bestCount = kv.Value; }
        return best;
    }

    /// <summary>Saturation of an OLE colour (0 grey .. 1 fully saturated).</summary>
    private static double OleSaturation(int ole)
    {
        int r = ole & 0xFF, g = (ole >> 8) & 0xFF, b = (ole >> 16) & 0xFF;
        int mx = Math.Max(r, Math.Max(g, b)), mn = Math.Min(r, Math.Min(g, b));
        return mx <= 0 ? 0.0 : (double)(mx - mn) / mx;
    }

    /// <summary>Euclidean RGB distance between two OLE colours.</summary>
    private static double OleDistance(int a, int b)
    {
        double dr = (a & 0xFF) - (b & 0xFF);
        double dg = ((a >> 8) & 0xFF) - ((b >> 8) & 0xFF);
        double db = ((a >> 16) & 0xFF) - ((b >> 16) & 0xFF);
        return Math.Sqrt(dr * dr + dg * dg + db * db);
    }

    private static object ThemeCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        // v1.39 (P0-3): -Detect samples the colours the deck actually paints (see DetectTheme).
        // Bound count: the wrapper sends detectPages, raw JSON callers send pages; accept both.
        if (a.Flag("detect", false))
            return DetectTheme(p, a.Has("pages") ? a.Int("pages", 20) : a.Int("detectPages", 20));
        string path = ThemePath(p);
        bool reset = a.Flag("reset", false);
        string setPath = a.Str("set", null);

        if (reset)
        {
            if (File.Exists(path)) File.Delete(path);
            try
            {
                dynamic tags = p.Tags;
                if (tags != null) tags.Delete(ThemeTagName);
            }
            catch (Exception) { }
            return new Dictionary<string, object> { { "reset", true }, { "theme", DeckTheme.Load(p).ToBag() } };
        }
        if (setPath != null)
        {
            if (!File.Exists(setPath)) throw new Fail("BAD_ARGS", "theme file not found: " + setPath);
            Bag b = new Bag(Json.Parse(File.ReadAllText(setPath, Encoding.UTF8)));
            DeckTheme t = DeckTheme.FromBag(b, new DeckTheme());
            File.WriteAllText(path, Json.Write(t.ToBag()), new UTF8Encoding(false));
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["set"] = path;
            r["theme"] = t.ToBag();
            // v1.32: keep a copy inside the deck as well, so the palette survives a machine move
            r["tags"] = ThemeTagWrite(p, Json.Write(t.ToBag()), false);
            if (a.Flag("apply", false)) r["applied"] = ApplyThemeAll(p, t);
            return r;
        }
        if (a.Flag("apply", false))
        {
            string src;
            DeckTheme t = DeckTheme.LoadWithSource(p, out src);
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["theme"] = t.ToBag();
            r["themeSource"] = src;
            r["applied"] = ApplyThemeAll(p, t);
            // v1.39: make it explicit that this is the template palette, not the painted one
            r["observedAvailable"] = false;
            r["observedHint"] = "this is the theme file/default palette, not what this deck paints - run `theme -Detect` to sample the actual colours";
            return r;
        }
        string source;
        DeckTheme cur = DeckTheme.LoadWithSource(p, out source);
        return new Dictionary<string, object> {
            { "path", path },
            { "theme", cur.ToBag() },
            { "themeSource", source },
            { "observedAvailable", false },
            { "observedHint", "this is the theme file/default palette, not what this deck paints - run `theme -Detect` to sample the actual colours" },
            { "tags", a.Flag("probe", false) ? ThemeTagWrite(p, "", true) : (object)new Dictionary<string, object> { { "note", "run `theme -Probe` to test whether this deck accepts Presentation.Tags" } } },
            { "note", "theme is per deck; set it with -Set <json>, restyle existing slides with -Apply. Defaults: \u6c34\u5229\u6df1\u84dd #1F4E79 + \u91d1 #C99700 + \u5fae\u8f6f\u96c5\u9ed1" }
        };
    }

    private static object ApplyThemeAll(dynamic p, DeckTheme th)
    {
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        int styled = 0, footers = 0, kept = 0;
        double pw = 960, phh = 540;
        try
        {
            pw = Convert.ToDouble(p.PageSetup.SlideWidth, CultureInfo.InvariantCulture);
            phh = Convert.ToDouble(p.PageSetup.SlideHeight, CultureInfo.InvariantCulture);
        }
        catch (Exception) { }
        for (int k = 1; k <= n; k++)
        {
            dynamic s = p.Slides.Item(k);
            styled += ApplyThemeToSlide(s, th, k);
            footers += AddFooter(s, th, k, k == 1);
            if (k > 1 && th.PageNumber && HasHandPageNumberText(s, pw, phh)) kept++;
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["slides"] = n;
        r["restyledShapes"] = styled;
        r["footers"] = footers;
        r["pageNumbersKept"] = kept;
        return r;
    }

    /// <summary>Dark colour blocks on a slide (the presets' bands). Text sitting on one of
    /// them must be white, otherwise a theme pass turns an end-slide title invisible.</summary>
    private static List<double[]> DarkRects(dynamic slide)
    {
        List<double[]> list = new List<double[]>();
        int count = 0;
        try { count = (int)slide.Shapes.Count; }
        catch (Exception) { }
        for (int k = 1; k <= count; k++)
        {
            dynamic sh = null;
            try { sh = slide.Shapes.Item(k); }
            catch (Exception) { continue; }
            string name = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
            if (!IsDecoration(name) || name.ToLowerInvariant() == "accentline" || name.ToLowerInvariant() == "divider") continue;
            double l = Convert.ToDouble(TryGet(() => (object)sh.Left, (object)0.0), CultureInfo.InvariantCulture);
            double t = Convert.ToDouble(TryGet(() => (object)sh.Top, (object)0.0), CultureInfo.InvariantCulture);
            double w = Convert.ToDouble(TryGet(() => (object)sh.Width, (object)0.0), CultureInfo.InvariantCulture);
            double h = Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture);
            if (w > 0 && h > 0) list.Add(new double[] { l, t, w, h });
        }
        return list;
    }

    private static bool OverDark(List<double[]> rects, double cx, double cy)
    {
        foreach (double[] r in rects)
            if (cx >= r[0] && cx <= r[0] + r[2] && cy >= r[1] && cy <= r[1] + r[3]) return true;
        return false;
    }

    /// <summary>Re-colour and re-font the text shapes of one slide according to the theme.</summary>
    private static int ApplyThemeToSlide(dynamic slide, DeckTheme th, int index)
    {
        int count = 0, done = 0;
        try { count = (int)slide.Shapes.Count; }
        catch (Exception) { }
        List<double[]> darks = DarkRects(slide);
        for (int k = 1; k <= count; k++)
        {
            dynamic sh = null;
            try { sh = slide.Shapes.Item(k); }
            catch (Exception) { continue; }
            string text = ShapeText(sh);
            if (text.Length == 0) continue;
            string name = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
            if (IsDecoration(name)) continue;
            bool isTitle = name == "title" || name == "sectionTitle" || name == "number";
            bool isSub = name == "subtitle" || name == "footer" || name == "pageNo";
            if (!isTitle && !isSub)
            {
                double sz = Convert.ToDouble(TryGet(() => (object)sh.TextFrame.TextRange.Font.Size, (object)0.0), CultureInfo.InvariantCulture);
                isTitle = sz >= 26;
            }
            double l = Convert.ToDouble(TryGet(() => (object)sh.Left, (object)0.0), CultureInfo.InvariantCulture);
            double t = Convert.ToDouble(TryGet(() => (object)sh.Top, (object)0.0), CultureInfo.InvariantCulture);
            double w = Convert.ToDouble(TryGet(() => (object)sh.Width, (object)0.0), CultureInfo.InvariantCulture);
            double h = Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture);
            bool dark = OverDark(darks, l + w / 2, t + h / 2);
            try
            {
                dynamic tr = sh.TextFrame.TextRange;
                string font = isTitle ? th.TitleFont : th.Font;
                tr.Font.Name = font;
                tr.Font.NameFarEast = font;
                if (dark) tr.Font.Color.RGB = th.White;
                else if (isSub) tr.Font.Color.RGB = th.Muted;
                else if (isTitle) tr.Font.Color.RGB = th.Title;
                else tr.Font.Color.RGB = th.Text;
                done++;
            }
            catch (Exception) { }
        }
        return done;
    }

    /// <summary>v1.40: a deck that already carries its own page numbers (a small digit text box in
    /// the bottom band, the way most Chinese report decks do it) must not get a second one from
    /// -Apply. Detected the same way the check rule detects it.</summary>
    private static bool HasHandPageNumberText(dynamic slide, double W, double H)
    {
        int count = 0;
        try { count = (int)slide.Shapes.Count; }
        catch (Exception) { }
        for (int k = 1; k <= count; k++)
        {
            dynamic sh = null;
            try { sh = slide.Shapes.Item(k); }
            catch (Exception) { continue; }
            string name = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
            if (name == "pageNo" || name == "footer") continue;
            if (PlaceholderTypeOf(sh) == 13) return true; // native slide-number placeholder
            string t = ShapeText(sh).Trim();
            if (t.Length == 0 || t.Length > 3) continue;
            bool digits = true;
            foreach (char c in t) { if (c < '0' || c > '9') { digits = false; break; } }
            if (!digits) continue;
            double top = Convert.ToDouble(TryGet(() => (object)sh.Top, (object)0.0), CultureInfo.InvariantCulture);
            if (top >= H * 0.75) return true;
        }
        return false;
    }

    /// <summary>Bottom footer line + page number (skipped on the cover when the theme says so).</summary>
    private static int AddFooter(dynamic slide, DeckTheme th, int index, bool isCover)
    {
        if (isCover && th.SkipFooterOnCover) return 0;
        if (th.Footer == null || (th.Footer.Length == 0 && !th.PageNumber)) return 0;
        double W = 960, H = 540;
        // page size is not on the slide object; derive from an existing shape or use defaults
        try
        {
            dynamic shp = slide.Shapes.Item(1);
            W = Math.Max(Convert.ToDouble(shp.Left, CultureInfo.InvariantCulture) * 2 + Convert.ToDouble(shp.Width, CultureInfo.InvariantCulture), 640);
        }
        catch (Exception) { }
        int added = 0;
        List<double[]> darks = DarkRects(slide);
        bool footerDark = OverDark(darks, 40 + W * 0.3, H - 23);
        bool pageDark = OverDark(darks, W - 60, H - 23);
        int footerColor = footerDark ? th.White : th.Muted;
        int pageColor = pageDark ? th.White : th.Muted;
        // replace an old footer/page number so repeated -Apply does not stack them
        int count = 0;
        try { count = (int)slide.Shapes.Count; }
        catch (Exception) { }
        for (int k = count; k >= 1; k--)
        {
            dynamic sh = null;
            try { sh = slide.Shapes.Item(k); }
            catch (Exception) { continue; }
            string name = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
            if (name == "footer" || name == "pageNo") { try { sh.Delete(); } catch (Exception) { } }
        }
        if (!string.IsNullOrEmpty(th.Footer))
        {
            try
            {
                dynamic tb = slide.Shapes.AddTextbox(1, 40f, (float)(H - 34), (float)(W * 0.6), 22f);
                tb.Name = "footer";
                dynamic tr = tb.TextFrame.TextRange;
                tr.Text = th.Footer;
                tr.Font.Size = 10f;
                tr.Font.Color.RGB = footerColor;
                tr.Font.Name = th.Font;
                tr.Font.NameFarEast = th.Font;
                added++;
            }
            catch (Exception) { }
        }
        if (th.PageNumber && !HasHandPageNumberText(slide, W, H))
        {
            try
            {
                dynamic tb = slide.Shapes.AddTextbox(1, (float)(W - 90), (float)(H - 34), 50f, 22f);
                tb.Name = "pageNo";
                dynamic tr = tb.TextFrame.TextRange;
                tr.Text = index.ToString(CultureInfo.InvariantCulture);
                tr.Font.Size = 10f;
                tr.Font.Color.RGB = pageColor;
                tr.Font.Name = th.Font;
                tr.Font.NameFarEast = th.Font;
                tr.ParagraphFormat.Alignment = 3; // right
                added++;
            }
            catch (Exception) { }
        }
        return added;
    }

    // ------------------------------------------------------------ audit (mechanical pre-check)

    private static object AuditCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        double W = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
        double H = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
        int minFont = a.Int("minFont", 12);
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        int from = Math.Max(1, a.Int("from", 1));
        int to = a.Int("to", 0);
        if (to <= 0 || to > n) to = n;

        List<object> issues = new List<object>();
        for (int k = from; k <= to; k++)
        {
            dynamic s = p.Slides.Item(k);
            int count = 0;
            try { count = (int)s.Shapes.Count; }
            catch (Exception) { }
            List<double[]> boxes = new List<double[]>();
            List<string> boxNames = new List<string>();
            bool hasText = false, hasPicture = false, hasTitle = false;
            for (int j = 1; j <= count; j++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(j); }
                catch (Exception) { continue; }
                string name = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (IsTakeoverMark(name)) continue;   // the badge is ours, not a layout problem
                int type = (int)TryGet(() => (object)(int)sh.Type, (object)0);
                double l = Convert.ToDouble(TryGet(() => (object)sh.Left, (object)0.0), CultureInfo.InvariantCulture);
                double t = Convert.ToDouble(TryGet(() => (object)sh.Top, (object)0.0), CultureInfo.InvariantCulture);
                double w = Convert.ToDouble(TryGet(() => (object)sh.Width, (object)0.0), CultureInfo.InvariantCulture);
                double h = Convert.ToDouble(TryGet(() => (object)sh.Height, (object)0.0), CultureInfo.InvariantCulture);
                string text = ShapeText(sh);
                if (text.Trim().Length > 0) hasText = true;
                if (type == 13 || type == 11) hasPicture = true;
                if (name == "title" || name == "sectionTitle") hasTitle = true;
                int phKind = PlaceholderTypeOf(sh);
                if (phKind == 1 || phKind == 3) hasTitle = true;

                // 1) outside the slide frame
                if (l < -2 || t < -2 || (w > 0 && l + w > W + 2) || (h > 0 && t + h > H + 2))
                    issues.Add(Issue(k, name, "outOfFrame", "shape sits outside the slide (" + R(l) + "," + R(t) + " " + R(w) + "x" + R(h) + ")"));

                if (text.Trim().Length > 0)
                {
                    // 2) text taller than its box (the classic overflow)
                    double boundH = Convert.ToDouble(TryGet(() => (object)sh.TextFrame.TextRange.BoundHeight, (object)0.0), CultureInfo.InvariantCulture);
                    if (boundH > 0 && h > 0 && boundH > h + 4)
                        issues.Add(Issue(k, name, "textOverflow", "text needs " + R(boundH) + "pt but the box is " + R(h) + "pt tall"));
                    // 3) too small to read when projected (footer / page number are legitimately small)
                    bool isFurniture = name == "footer" || name == "pageNo";
                    double sz = Convert.ToDouble(TryGet(() => (object)sh.TextFrame.TextRange.Font.Size, (object)0.0), CultureInfo.InvariantCulture);
                    if (!isFurniture && sz >= 1 && sz < minFont)
                        issues.Add(Issue(k, name, "fontTooSmall", R(sz) + "pt < " + minFont + "pt"));
                }

                // 4) picture too small to show its lettering
                if ((type == 13 || type == 11) && w > 0 && w < W * 0.2)
                    issues.Add(Issue(k, name, "imageTooSmall", "picture is only " + R(w / W * 100) + "% of slide width"));

                if (w > 0 && h > 0) { boxes.Add(new double[] { l, t, w, h }); boxNames.Add(name); }
            }

            // 5) pairwise overlap (a picture under a text box is almost always an accident;
            //    colour bands and rules are meant to sit under text, so they are skipped)
            for (int i = 0; i < boxes.Count; i++)
                for (int m = i + 1; m < boxes.Count; m++)
                {
                    if (IsDecoration(boxNames[i]) || IsDecoration(boxNames[m])) continue;
                    double ox = Math.Min(boxes[i][0] + boxes[i][2], boxes[m][0] + boxes[m][2]) - Math.Max(boxes[i][0], boxes[m][0]);
                    double oy = Math.Min(boxes[i][1] + boxes[i][3], boxes[m][1] + boxes[m][3]) - Math.Max(boxes[i][1], boxes[m][1]);
                    if (ox <= 0 || oy <= 0) continue;
                    double inter = ox * oy;
                    double small = Math.Min(boxes[i][2] * boxes[i][3], boxes[m][2] * boxes[m][3]);
                    if (small > 0 && inter / small > 0.30)
                        issues.Add(Issue(k, boxNames[i] + " x " + boxNames[m], "overlap", R(inter / small * 100) + "% of the smaller shape is covered"));
                }

            // 6) empty / untitled slide
            if (!hasText && !hasPicture) issues.Add(Issue(k, "-", "emptySlide", "no text and no picture"));
            else if (hasText && !hasTitle) issues.Add(Issue(k, "-", "noTitle", "no title shape (name title/sectionTitle or a title placeholder)"));
        }

        Dictionary<string, object> r = new Dictionary<string, object>();
        r["slides"] = n;
        r["checked"] = new Dictionary<string, object> { { "from", from }, { "to", to } };
        r["issues"] = issues;
        r["count"] = issues.Count;
        r["note"] = "mechanical pre-check only: it cannot judge aesthetics. Render the flagged slides (and -Overview for the whole deck) before telling the user it is ready.";
        return r;
    }

    private static Dictionary<string, object> Issue(int slide, string shape, string kind, string detail)
    {
        return new Dictionary<string, object> {
            { "slide", slide }, { "shape", shape }, { "kind", kind }, { "detail", detail }
        };
    }

    private static double R(double v) { return Math.Round(v, 1); }

    /// <summary>Colour bands / rules created by the presets: they are supposed to be covered.</summary>
    private static bool IsDecoration(string name)
    {
        if (name == null) return false;
        if (IsTakeoverMark(name)) return true;
        string n = name.ToLowerInvariant();
        return n == "coverband" || n == "sectionband" || n == "endbackground" || n == "accentline" || n == "divider";
    }

    // ------------------------------------------------------------ align / z-order

    private static object AlignCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        string mode = a.Need("mode").ToLowerInvariant();
        List<dynamic> shapes = ResolveShapes(slide, a.Str("shapes", null));
        if (shapes.Count == 0) throw new Fail("BAD_ARGS", "no shapes matched; read the slide to get shape names");
        double W = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);

        if (mode == "left") { double v = Min(shapes, "Left"); foreach (dynamic s in shapes) s.Left = (float)v; }
        else if (mode == "right") { double v = Max(shapes, "Left", "Width"); foreach (dynamic s in shapes) s.Left = (float)(v - Convert.ToDouble(s.Width, CultureInfo.InvariantCulture)); }
        else if (mode == "top") { double v = Min(shapes, "Top"); foreach (dynamic s in shapes) s.Top = (float)v; }
        else if (mode == "bottom") { double v = Max(shapes, "Top", "Height"); foreach (dynamic s in shapes) s.Top = (float)(v - Convert.ToDouble(s.Height, CultureInfo.InvariantCulture)); }
        else if (mode == "center-h") { foreach (dynamic s in shapes) s.Left = (float)((W - Convert.ToDouble(s.Width, CultureInfo.InvariantCulture)) / 2); }
        else if (mode == "same-width") { double v = Convert.ToDouble(shapes[0].Width, CultureInfo.InvariantCulture); foreach (dynamic s in shapes) s.Width = (float)v; }
        else if (mode == "same-height") { double v = Convert.ToDouble(shapes[0].Height, CultureInfo.InvariantCulture); foreach (dynamic s in shapes) s.Height = (float)v; }
        else if (mode == "distribute-h" || mode == "distribute-v")
        {
            bool horiz = mode == "distribute-h";
            shapes.Sort((x, y) => Convert.ToDouble(horiz ? x.Left : x.Top, CultureInfo.InvariantCulture)
                .CompareTo(Convert.ToDouble(horiz ? y.Left : y.Top, CultureInfo.InvariantCulture)));
            if (shapes.Count < 3) throw new Fail("BAD_ARGS", "distribute needs at least 3 shapes");
            double first = Convert.ToDouble(horiz ? shapes[0].Left : shapes[0].Top, CultureInfo.InvariantCulture);
            double last = Convert.ToDouble(horiz ? shapes[shapes.Count - 1].Left : shapes[shapes.Count - 1].Top, CultureInfo.InvariantCulture);
            double total = horiz ? Convert.ToDouble(shapes[shapes.Count - 1].Width, CultureInfo.InvariantCulture)
                                  : Convert.ToDouble(shapes[shapes.Count - 1].Height, CultureInfo.InvariantCulture);
            double span = last + total - first;
            double sum = 0;
            foreach (dynamic s in shapes) sum += Convert.ToDouble(horiz ? s.Width : s.Height, CultureInfo.InvariantCulture);
            double gap = (span - sum) / (shapes.Count - 1);
            double cursor = first;
            foreach (dynamic s in shapes)
            {
                if (horiz) { s.Left = (float)cursor; cursor += Convert.ToDouble(s.Width, CultureInfo.InvariantCulture) + gap; }
                else { s.Top = (float)cursor; cursor += Convert.ToDouble(s.Height, CultureInfo.InvariantCulture) + gap; }
            }
        }
        else throw new Fail("BAD_ARGS", "unknown mode \"" + mode + "\"; use left|right|top|bottom|center-h|same-width|same-height|distribute-h|distribute-v");

        List<object> done = new List<object>();
        foreach (dynamic s in shapes)
            done.Add(new Dictionary<string, object> {
                { "name", Convert.ToString(TryGet(() => (object)s.Name, ""), CultureInfo.InvariantCulture) },
                { "l", R(Convert.ToDouble(TryGet(() => (object)s.Left, (object)0.0), CultureInfo.InvariantCulture)) },
                { "t", R(Convert.ToDouble(TryGet(() => (object)s.Top, (object)0.0), CultureInfo.InvariantCulture)) },
                { "w", R(Convert.ToDouble(TryGet(() => (object)s.Width, (object)0.0), CultureInfo.InvariantCulture)) },
                { "h", R(Convert.ToDouble(TryGet(() => (object)s.Height, (object)0.0), CultureInfo.InvariantCulture)) }
            });
        return new Dictionary<string, object> { { "mode", mode }, { "shapes", done }, { "note", "geometry is reported back; render the slide if it matters" } };
    }

    private static double Min(List<dynamic> shapes, string prop)
    {
        double v = double.MaxValue;
        foreach (dynamic s in shapes)
        {
            double cur = Convert.ToDouble(prop == "Left" ? s.Left : s.Top, CultureInfo.InvariantCulture);
            v = Math.Min(v, cur);
        }
        return v == double.MaxValue ? 0 : v;
    }

    private static double Max(List<dynamic> shapes, string prop, string sizeProp)
    {
        double v = double.MinValue;
        foreach (dynamic s in shapes)
        {
            double start = Convert.ToDouble(sizeProp == "Width" ? s.Left : s.Top, CultureInfo.InvariantCulture);
            double size = Convert.ToDouble(sizeProp == "Width" ? s.Width : s.Height, CultureInfo.InvariantCulture);
            v = Math.Max(v, start + size);
        }
        return v == double.MinValue ? 0 : v;
    }

    private static List<dynamic> ResolveShapes(dynamic slide, string list)
    {
        List<dynamic> result = new List<dynamic>();
        int count = 0;
        try { count = (int)slide.Shapes.Count; }
        catch (Exception) { }
        if (list == null || list.Trim().Length == 0 || list.Trim() == "*" || list.Trim().ToLowerInvariant() == "all")
        {
            for (int k = 1; k <= count; k++)
            {
                try
                {
                    dynamic sh0 = slide.Shapes.Item(k);
                    string nm0 = Convert.ToString(TryGet(() => (object)sh0.Name, ""), CultureInfo.InvariantCulture);
                    if (IsTakeoverMark(nm0)) continue;   // "all shapes" never means our own badge
                    result.Add(sh0);
                }
                catch (Exception) { }
            }
            return result;
        }
        foreach (string raw in list.Split(','))
        {
            string want = raw.Trim();
            if (want.Length == 0) continue;
            int idx;
            if (int.TryParse(want, out idx))
            {
                if (idx >= 1 && idx <= count) result.Add(slide.Shapes.Item(idx));
                continue;
            }
            for (int k = 1; k <= count; k++)
            {
                dynamic sh = slide.Shapes.Item(k);
                string name = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (string.Equals(name, want, StringComparison.OrdinalIgnoreCase)) { result.Add(sh); break; }
            }
        }
        return result;
    }

    private static object ZorderCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        dynamic slide = SlideAt(p, a.Int("slide", 0));
        dynamic sh = ResolveShape(slide, a, "name", "shapeIdx", true);
        string where = a.Str("where", "front").ToLowerInvariant();
        if (where == "front") sh.ZOrder(0);        // msoBringToFront
        else if (where == "back") sh.ZOrder(1);    // msoSendToBack
        else throw new Fail("BAD_ARGS", "-Where must be front|back");
        return new Dictionary<string, object> {
            { "shape", Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture) },
            { "where", where },
            { "index", TryGet(() => (object)(int)sh.ZOrderPosition, null) }
        };
    }

    // ------------------------------------------------------------ restore (text level)

    private sealed class SnapShapeInfo
    {
        public int Index;
        public string Id = "";
        public string Name = "";
        public string Text = "";
        public int Ph;
        public string Where = "";
        public string Path = "";
        public dynamic LiveShape;
    }

    private sealed class SnapSlideInfo
    {
        public int Index;
        public string Id = "";
        public string Key = "";
        public List<SnapShapeInfo> Shapes = new List<SnapShapeInfo>();
    }

    private sealed class SlideIdentityInfo
    {
        public int Index;
        public string Id = "";
        public string Key = "";
    }

    private sealed class RestoreTextPlan
    {
        public dynamic Shape;
        public string Want = "";
        public string Now = "";
        public int Slide;
        public string ShapeName = "";
    }

    private static string NormalizeIdentityId(string s)
    {
        if (s == null) return "";
        s = s.Trim();
        if (s.Length == 0 || s == "0") return "";
        return s;
    }

    private static string ShapeIdOf(dynamic sh)
    {
        object v = TryGet(() => (object)sh.Id, null);
        if (v == null) v = TryGet(() => (object)sh.ShapeId, null);
        if (v == null) return "";
        return NormalizeIdentityId(Convert.ToString(v, CultureInfo.InvariantCulture));
    }

    private static string SlideIdOf(dynamic sl)
    {
        object v = TryGet(() => (object)sl.SlideID, null);
        if (v == null) v = TryGet(() => (object)sl.SlideId, null);
        if (v == null) return "";
        return NormalizeIdentityId(Convert.ToString(v, CultureInfo.InvariantCulture));
    }

    private static bool IdEquals(string a, string b)
    {
        return a != null && b != null && a.Length > 0 && b.Length > 0
            && string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    private static bool PathEquals(string a, string b)
    {
        if (a == null || b == null || a.Length == 0 || b.Length == 0) return false;
        return string.Equals(FullPathOf(a), FullPathOf(b), StringComparison.OrdinalIgnoreCase);
    }

    private static string SlideKeyFromSnapShapes(List<SnapShapeInfo> shapes)
    {
        string title = null, first = null;
        foreach (SnapShapeInfo sh in shapes)
        {
            string key = NormalizePageKey(sh.Text);
            if (key.Length == 0) continue;
            if (title == null && (sh.Ph == 1 || sh.Ph == 3 || IsTitleShapeName(sh.Name))) title = key;
            if (first == null) first = key;
        }
        if (title != null) return title;
        return first != null ? first : "";
    }

    private static List<SnapSlideInfo> CollectLiveSlides(dynamic p)
    {
        List<SnapSlideInfo> list = new List<SnapSlideInfo>();
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { n = 0; }
        for (int k = 1; k <= n; k++)
        {
            dynamic s = null;
            try { s = p.Slides.Item(k); }
            catch (Exception) { continue; }
            SnapSlideInfo si = new SnapSlideInfo();
            si.Index = k;
            si.Id = SlideIdOf(s);
            int sc = 0;
            try { sc = (int)s.Shapes.Count; }
            catch (Exception) { sc = 0; }
            for (int j = 1; j <= sc; j++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(j); }
                catch (Exception) { continue; }
                string nm = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (IsTakeoverMark(nm)) continue;
                SnapShapeInfo x = new SnapShapeInfo();
                x.Index = j;
                x.Id = ShapeIdOf(sh);
                x.Name = nm;
                x.Text = ShapeText(sh);
                x.Ph = PlaceholderTypeOf(sh);
                x.LiveShape = sh;
                si.Shapes.Add(x);
            }
            si.Key = SlideKeyFromSnapShapes(si.Shapes);
            list.Add(si);
        }
        return list;
    }

    private static List<SnapSlideInfo> ParsePlainSnapshot(Bag snap)
    {
        List<SnapSlideInfo> list = new List<SnapSlideInfo>();
        List<object> raw = snap.List("slides");
        List<object> ids = snap.Has("slideIds") ? snap.List("slideIds") : null;
        for (int i = 0; i < raw.Count; i++)
        {
            SnapSlideInfo si = new SnapSlideInfo();
            si.Index = i + 1;
            if (ids != null && i < ids.Count && ids[i] != null)
                si.Id = NormalizeIdentityId(Convert.ToString(ids[i], CultureInfo.InvariantCulture));
            List<object> row = raw[i] as List<object>;
            if (row == null)
                throw new Fail("BAD_ARGS", "snapshot slide " + (i + 1) + " is not a shape list");
            foreach (object so in row)
            {
                Dictionary<string, object> d = so as Dictionary<string, object>;
                if (d == null) continue;
                SnapShapeInfo sh = new SnapShapeInfo();
                sh.Index = si.Shapes.Count + 1;
                object v = null;
                if (d.TryGetValue("name", out v) && v != null)
                    sh.Name = Convert.ToString(v, CultureInfo.InvariantCulture);
                if (d.TryGetValue("text", out v) && v != null)
                    sh.Text = Convert.ToString(v, CultureInfo.InvariantCulture);
                if (d.TryGetValue("ph", out v) && v != null)
                {
                    try { sh.Ph = Convert.ToInt32(v, CultureInfo.InvariantCulture); } catch (Exception) { sh.Ph = 0; }
                }
                if (d.TryGetValue("id", out v) && v != null)
                    sh.Id = NormalizeIdentityId(Convert.ToString(v, CultureInfo.InvariantCulture));
                si.Shapes.Add(sh);
            }
            si.Key = SlideKeyFromSnapShapes(si.Shapes);
            list.Add(si);
        }
        return list;
    }

    private static List<SlideIdentityInfo> IdentitiesOf(List<SnapSlideInfo> slides)
    {
        List<SlideIdentityInfo> list = new List<SlideIdentityInfo>();
        foreach (SnapSlideInfo s in slides)
        {
            SlideIdentityInfo x = new SlideIdentityInfo();
            x.Index = s.Index;
            x.Id = s.Id;
            x.Key = s.Key;
            list.Add(x);
        }
        return list;
    }

    private static bool HasAnySlideId(List<SnapSlideInfo> slides)
    {
        foreach (SnapSlideInfo s in slides) if (s.Id.Length > 0) return true;
        return false;
    }

    /// <summary>Resolve one snapshot page to a live page without ever using the page number as
    /// identity. Stable slide ids win; otherwise a page key that is unique on BOTH sides is the
    /// only proof accepted - raw slide count alone is never proof.</summary>
    private static bool ResolveSlideMatch(
        SlideIdentityInfo snap, List<SlideIdentityInfo> allSnaps, List<SlideIdentityInfo> lives,
        bool liveHasSlideIds, out SlideIdentityInfo match, out string code, out string detail, out bool missing)
    {
        match = null; code = null; detail = null; missing = false;
        if (snap.Id.Length > 0 && liveHasSlideIds)
        {
            List<SlideIdentityInfo> cands = new List<SlideIdentityInfo>();
            foreach (SlideIdentityInfo l in lives) if (IdEquals(l.Id, snap.Id)) cands.Add(l);
            if (cands.Count == 1) { match = cands[0]; return true; }
            if (cands.Count > 1)
            {
                code = "AMBIGUOUS_SLIDE_ID";
                detail = "multiple current slides carry slide id " + snap.Id;
                return false;
            }
            code = "SLIDE_MISSING";
            detail = "snapshot slide " + snap.Index + " (slide id " + snap.Id + ") is no longer present in the deck";
            missing = true;
            return false;
        }
        if (snap.Key.Length > 0)
        {
            int snapKeyCount = 0;
            foreach (SlideIdentityInfo s in allSnaps) if (PageKeyEquals(s.Key, snap.Key)) snapKeyCount++;
            if (snapKeyCount > 1)
            {
                code = "AMBIGUOUS_PAGE_KEY";
                detail = "snapshot has " + snapKeyCount + " slides sharing page key \"" + Clip(snap.Key, 60) + "\" and no stable slide id proves which one is the target";
                return false;
            }
            List<SlideIdentityInfo> cands = new List<SlideIdentityInfo>();
            foreach (SlideIdentityInfo l in lives) if (PageKeyEquals(l.Key, snap.Key)) cands.Add(l);
            if (cands.Count == 1) { match = cands[0]; return true; }
            if (cands.Count > 1)
            {
                code = "AMBIGUOUS_PAGE_KEY";
                detail = "current deck has " + cands.Count + " slides sharing page key \"" + Clip(snap.Key, 60) + "\" and no stable slide id proves which one is the target";
                return false;
            }
        }
        code = "UNVERIFIED_SLIDE";
        detail = "snapshot slide " + snap.Index + " cannot be uniquely matched to a current slide (snapshot id=\""
            + snap.Id + "\", page key=\"" + Clip(snap.Key, 40) + "\"); page numbers are not used as identity";
        return false;
    }

    private static bool ResolveShapeMatch(
        SnapShapeInfo snap, List<SnapShapeInfo> snapShapes, List<SnapShapeInfo> liveShapes,
        bool liveHasShapeIds, out SnapShapeInfo match, out string code, out string detail, out bool missing)
    {
        match = null; code = null; detail = null; missing = false;
        if (snap.Id.Length > 0 && liveHasShapeIds)
        {
            List<SnapShapeInfo> cands = new List<SnapShapeInfo>();
            foreach (SnapShapeInfo l in liveShapes) if (IdEquals(l.Id, snap.Id)) cands.Add(l);
            if (cands.Count == 1) { match = cands[0]; return true; }
            if (cands.Count > 1)
            {
                code = "AMBIGUOUS_SHAPE_ID";
                detail = "multiple current shapes carry shape id " + snap.Id;
                return false;
            }
            code = "SHAPE_MISSING";
            detail = "shape \"" + snap.Name + "\" (id " + snap.Id + ") is no longer present on the matched slide";
            missing = true;
            return false;
        }
        if (snap.Name.Length == 0)
        {
            code = "UNVERIFIED_SHAPE";
            detail = "snapshot shape has no stable id and no name; cannot verify which shape to restore";
            return false;
        }
        int snapCount = 0;
        foreach (SnapShapeInfo s in snapShapes) if (string.Equals(s.Name, snap.Name, StringComparison.OrdinalIgnoreCase)) snapCount++;
        if (snapCount > 1)
        {
            code = "AMBIGUOUS_SHAPE_NAME";
            detail = "snapshot slide has " + snapCount + " shapes named \"" + snap.Name + "\" and no stable shape id disambiguates them";
            return false;
        }
        List<SnapShapeInfo> matches = new List<SnapShapeInfo>();
        foreach (SnapShapeInfo l in liveShapes)
            if (string.Equals(l.Name, snap.Name, StringComparison.OrdinalIgnoreCase)) matches.Add(l);
        if (matches.Count == 1) { match = matches[0]; return true; }
        if (matches.Count > 1)
        {
            code = "AMBIGUOUS_SHAPE_NAME";
            detail = "current slide has " + matches.Count + " shapes named \"" + snap.Name + "\" and no stable shape id disambiguates them";
            return false;
        }
        code = "SHAPE_MISSING";
        detail = "shape \"" + snap.Name + "\" is no longer present on the matched slide";
        missing = true;
        return false;
    }

    private static Dictionary<string, object> RestoreConflict(string code, string detail, int snapshotSlide, string shape)
    {
        Dictionary<string, object> c = new Dictionary<string, object>();
        c["code"] = code;
        c["reason"] = detail;
        c["slide"] = snapshotSlide;
        c["slideBefore"] = snapshotSlide;
        if (shape != null && shape.Length > 0) c["shape"] = shape;
        return c;
    }

    private static void RequireSnapshotDocument(Bag snap, string snapPath, dynamic p, bool slotSnapshot)
    {
        string curFull = "";
        try { curFull = FullPathOf(Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture)); }
        catch (Exception) { curFull = ""; }
        string snapFull = snap.Str("docPath", null);
        if (snapFull != null && snapFull.Trim().Length > 0)
        {
            if (!PathEquals(snapFull, curFull))
                throw new Fail("DOC_MISMATCH", "snapshot belongs to " + snapFull + ", not " + curFull + "; nothing was written");
            return;
        }
        string snapKey = snap.Str("docKey", null);
        if (snapKey != null && snapKey.Trim().Length > 0)
        {
            if (!string.Equals(snapKey.Trim(), DocKey(curFull), StringComparison.OrdinalIgnoreCase))
                throw new Fail("DOC_MISMATCH", "snapshot document key does not match " + curFull + "; nothing was written");
            return;
        }
        string curName = Convert.ToString(TryGet(() => (object)p.Name, ""), CultureInfo.InvariantCulture);
        if (slotSnapshot)
        {
            string legacyDoc = snap.Str("doc", null);
            if (legacyDoc != null && legacyDoc.Trim().Length > 0 && !string.Equals(legacyDoc.Trim(), curName, StringComparison.OrdinalIgnoreCase))
                throw new Fail("DOC_MISMATCH", "snapshot was taken from presentation \"" + legacyDoc + "\", not \"" + curName + "\"; nothing was written");
        }
        string snapDir = "";
        try { snapDir = Path.GetDirectoryName(FullPathOf(snapPath)); }
        catch (Exception) { snapDir = ""; }
        string ownDir = "";
        try { ownDir = SnapDirOf(p); }
        catch (Exception) { ownDir = ""; }
        if (snapDir.Length > 0 && ownDir.Length > 0 && PathEquals(snapDir, ownDir)) return;
        throw new Fail("DOC_UNVERIFIED", "snapshot " + snapPath
            + " has no full document identity and is not in this deck's snapshot folder; refusing restore (take a fresh snapshot)");
    }

    private static object RestoreCmd(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string since = a.Str("since", "last");
        string path;
        if (File.Exists(since)) path = since;
        else
        {
            path = SnapFile(p, since);
        }
        if (!File.Exists(path)) throw new Fail("BAD_ARGS", "snapshot not found: " + path + ". Take snapshot first (or pass -Since <file>).");
        Bag snap = new Bag(Json.Parse(File.ReadAllText(path, Encoding.UTF8)));
        bool slotSnap = snap.Has("cells");
        RequireSnapshotDocument(snap, path, p, slotSnap);
        // `replace` writes a richer snapshot (groups, table cells, notes, header/footer);
        // it restores through the same verified slot walker that produced it.
        if (slotSnap) return RestoreSlots(p, snap, a.Str("shapes", null), path);
        return RestorePlain(p, snap, a.Str("shapes", null), path);
    }

    private static object RestorePlain(dynamic p, Bag snap, string only, string path)
    {
        List<SnapSlideInfo> snapSlides = ParsePlainSnapshot(snap);
        List<SnapSlideInfo> liveSlides = CollectLiveSlides(p);
        List<SlideIdentityInfo> snapIds = IdentitiesOf(snapSlides);
        List<SlideIdentityInfo> liveIds = IdentitiesOf(liveSlides);
        bool liveHasSlideIds = HasAnySlideId(liveSlides);
        HashSet<string> wanted = null;
        if (only != null)
        {
            wanted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string raw in only.Split(',')) if (raw.Trim().Length > 0) wanted.Add(raw.Trim());
        }

        List<object> conflicts = new List<object>();
        List<RestoreTextPlan> plans = new List<RestoreTextPlan>();
        Dictionary<int, int> targetUsedBy = new Dictionary<int, int>();
        int missing = 0;
        foreach (SnapSlideInfo ss in snapSlides)
        {
            SlideIdentityInfo snapRef = new SlideIdentityInfo();
            snapRef.Index = ss.Index;
            snapRef.Id = ss.Id;
            snapRef.Key = ss.Key;
            SlideIdentityInfo match;
            string code, detail;
            bool slideMissing;
            if (!ResolveSlideMatch(snapRef, snapIds, liveIds, liveHasSlideIds, out match, out code, out detail, out slideMissing))
            {
                if (slideMissing) { missing++; continue; }
                conflicts.Add(RestoreConflict(code, detail, ss.Index, ""));
                continue;
            }
            if (targetUsedBy.ContainsKey(match.Index))
            {
                conflicts.Add(RestoreConflict("DUPLICATE_SLIDE_TARGET",
                    "snapshot slides " + targetUsedBy[match.Index] + " and " + ss.Index + " both resolve to current slide " + match.Index,
                    ss.Index, ""));
                continue;
            }
            targetUsedBy[match.Index] = ss.Index;
            SnapSlideInfo live = liveSlides[match.Index - 1];
            bool liveHasShapeIds = false;
            foreach (SnapShapeInfo l in live.Shapes) if (l.Id.Length > 0) { liveHasShapeIds = true; break; }
            HashSet<int> usedTargets = new HashSet<int>();
            foreach (SnapShapeInfo ssShape in ss.Shapes)
            {
                if (wanted != null)
                {
                    // Page-qualified -Shapes entries name the SNAPSHOT page (ss.Index), like
                    // Replace.cs PlanSlotCells - never the live page after inserts/deletes.
                    bool picked = wanted.Contains(ssShape.Name)
                        || wanted.Contains(ss.Index + "!" + ssShape.Name);
                    if (!picked) continue;
                }
                SnapShapeInfo target;
                string scode, sdetail;
                bool shapeMissing;
                if (!ResolveShapeMatch(ssShape, ss.Shapes, live.Shapes, liveHasShapeIds, out target, out scode, out sdetail, out shapeMissing))
                {
                    if (shapeMissing) { missing++; continue; }
                    conflicts.Add(RestoreConflict(scode, sdetail, ss.Index, ssShape.Name));
                    continue;
                }
                int targetIndex = live.Shapes.IndexOf(target);
                if (usedTargets.Contains(targetIndex))
                {
                    conflicts.Add(RestoreConflict("DUPLICATE_SHAPE_TARGET",
                        "more than one snapshot shape resolves to current slide " + match.Index + " shape \"" + target.Name + "\"",
                        ss.Index, ssShape.Name));
                    continue;
                }
                usedTargets.Add(targetIndex);
                string now = ShapeText(target.LiveShape);
                if (string.Equals(now, ssShape.Text, StringComparison.Ordinal)) continue;
                RestoreTextPlan plan = new RestoreTextPlan();
                plan.Shape = target.LiveShape;
                plan.Want = ssShape.Text;
                plan.Now = now;
                plan.Slide = match.Index;
                plan.ShapeName = target.Name;
                plans.Add(plan);
            }
        }

        if (conflicts.Count > 0)
        {
            Dictionary<string, object> refused = new Dictionary<string, object>();
            refused["since"] = path;
            refused["restored"] = 0;
            refused["failed"] = 0;
            refused["refused"] = true;
            refused["applied"] = false;
            if (missing > 0) refused["missing"] = missing;
            refused["conflicts"] = conflicts;
            refused["note"] = "restore refused before any write: " + conflicts.Count
                + " identity conflict(s). Page numbers are not used as identity; take a fresh snapshot or restore by explicit target.";
            return refused;
        }

        int restored = 0, failed = 0;
        List<object> details = new List<object>();
        foreach (RestoreTextPlan plan in plans)
        {
            try
            {
                plan.Shape.TextFrame.TextRange.Text = plan.Want;
                restored++;
                details.Add(new Dictionary<string, object> {
                    { "slide", plan.Slide }, { "shape", plan.ShapeName },
                    { "now", Clip(plan.Now, 50) }, { "restored", Clip(plan.Want, 50) }
                });
            }
            catch (Exception) { failed++; }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["since"] = path;
        r["restored"] = restored;
        r["failed"] = failed;
        if (missing > 0) r["missing"] = missing;
        if (details.Count > 0) r["details"] = details;
        r["note"] = "texts only: identity was verified against the snapshot document, slide and shape ids/page keys"
            + " (page numbers are not assumed); layout, sizes and shapes added after the snapshot are not reverted; run diff to confirm, then render before saving";
        return r;
    }

    // ------------------------------------------------------------ snapshot / diff

    private static string SnapshotDir()
    {
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "wps-office-cooperate", "ppt-snapshots");
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static List<object> DeckState(dynamic p)
    {
        List<object> slides = new List<object>();
        int n = 0;
        try { n = (int)p.Slides.Count; }
        catch (Exception) { }
        for (int k = 1; k <= n; k++)
        {
            dynamic s = p.Slides.Item(k);
            List<object> shapes = new List<object>();
            int sc = 0;
            try { sc = (int)s.Shapes.Count; }
            catch (Exception) { }
            for (int j = 1; j <= sc; j++)
            {
                dynamic sh = null;
                try { sh = s.Shapes.Item(j); }
                catch (Exception) { continue; }
                string shName = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (IsTakeoverMark(shName)) continue;   // never part of the deck baseline
                // v1.39: record the placeholder type so diff can identify the title page reliably
                // (0 = plain shape, 1/3 = title/center-title, 2 = body ...)
                int phType = PlaceholderTypeOf(sh);
                Dictionary<string, object> shState = new Dictionary<string, object> {
                    { "name", shName },
                    { "text", ShapeText(sh) },
                    { "ph", phType }
                };
                string shId = ShapeIdOf(sh);
                if (shId.Length > 0) shState["id"] = shId;
                shapes.Add(shState);
            }
            slides.Add(shapes);
        }
        return slides;
    }

    // Snapshots live under ppt-snapshots\<hash of the deck path>\ so two decks with the same
    // file name in different folders never share a baseline (multi-task sessions hit this).
    private static string SnapDirOf(dynamic p)
    {
        string full = Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture);
        string dir = Path.Combine(SnapshotDir(), DocKey(full));
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static string SnapFile(dynamic p, string tag)
    {
        string safe = new string((tag ?? "last").Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
        if (safe.Length == 0) safe = "last";
        return Path.Combine(SnapDirOf(p), safe + ".json");
    }

    private static string DocKey(string fullPath)
    {
        try
        {
            using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
            {
                byte[] b = sha.ComputeHash(Encoding.UTF8.GetBytes((fullPath ?? "").ToLowerInvariant()));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 8; i++) sb.Append(b[i].ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }
        catch (Exception) { return "nokey"; }
    }

    private static object SnapshotPres(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string tag = a.Str("tag", "last");
        string safe = new string(tag.Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
        if (safe.Length == 0) safe = "last";
        List<object> state = DeckState(p);
        List<object> slideIds = new List<object>();
        int slideCount = 0;
        try { slideCount = (int)p.Slides.Count; }
        catch (Exception) { slideCount = state.Count; }
        for (int k = 1; k <= slideCount; k++)
        {
            string sid = "";
            try { dynamic sl = p.Slides.Item(k); sid = SlideIdOf(sl); } catch (Exception) { }
            slideIds.Add(sid);
        }
        string full = "";
        try { full = FullPathOf(Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture)); }
        catch (Exception) { full = ""; }
        string path = SnapFile(p, safe);
        Dictionary<string, object> snap = new Dictionary<string, object>();
        snap["at"] = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
        snap["version"] = 2;
        snap["kind"] = "text-snapshot";
        snap["docPath"] = full;
        snap["docKey"] = DocKey(full);
        snap["slideIds"] = slideIds;
        snap["slides"] = state;
        File.WriteAllText(path, Json.Write(snap), new UTF8Encoding(false));

        int textShapes = 0;
        foreach (object sl in state) foreach (object sh in (List<object>)sl) if (((string)((Dictionary<string, object>)sh)["text"]).Length > 0) textShapes++;

        Dictionary<string, object> r = new Dictionary<string, object>();
        r["path"] = path;
        r["tag"] = tag;
        r["slides"] = state.Count;
        r["textShapes"] = textShapes;
        r["note"] = "text-level snapshot (shape names + texts + document/slide/shape ids); deck has no revision layer and COM edits bypass undo, so snapshot before big batches";
        return r;
    }

    private static object DiffPres(Bag a)
    {
        dynamic p = RequirePres(a, true);
        string since = a.Str("since", "last");
        string path;
        if (File.Exists(since)) path = since;
        else
        {
            path = SnapFile(p, since);
        }
        if (!File.Exists(path)) throw new Fail("BAD_ARGS", "snapshot not found: " + path + ". Take snapshot first (or pass -Since <file>).");
        Bag snap = new Bag(Json.Parse(File.ReadAllText(path, Encoding.UTF8)));
        List<object> before = snap.List("slides");
        List<object> now = DeckState(p);

        // v1.39 (P1-3): pages inserted/removed before the changed page used to shift every index
        // and flood changed[] with false positives.  Detect the index delta first by matching page
        // keys (title placeholder text, else the first non-empty shape text), then compare pages
        // through the mapping.  The shift is only accepted when it strictly increases the number of
        // matching page keys over shift 0, so unrelated edits can never invent a shift.
        List<string> beforeKeys = new List<string>();
        List<string> nowKeys = new List<string>();
        foreach (object sl in before) beforeKeys.Add(SlideKeyOf((List<object>)sl));
        foreach (object sl in now) nowKeys.Add(SlideKeyOf((List<object>)sl));
        int shift0Matches = CountPageKeyMatches(beforeKeys, nowKeys, 0);
        int bestShift = 0, bestMatches = shift0Matches;
        for (int s = 1; s <= 5; s++)   // small range only (-5..+5); bigger moves are a different deck
        {
            int plus = CountPageKeyMatches(beforeKeys, nowKeys, s);
            if (plus > bestMatches) { bestMatches = plus; bestShift = s; }
            int minus = CountPageKeyMatches(beforeKeys, nowKeys, -s);
            if (minus > bestMatches) { bestMatches = minus; bestShift = -s; }
        }
        bool shifted = bestMatches > shift0Matches && bestMatches > 0;
        int indexShift = shifted ? bestShift : 0;

        List<object> changed = new List<object>();
        int added = Math.Max(0, now.Count - before.Count);
        int removed = Math.Max(0, before.Count - now.Count);
        int compared = 0;
        for (int i = 0; i < now.Count; i++)
        {
            int j = i - indexShift;
            if (j < 0 || j >= before.Count) continue;   // page exists on one side only (added/removed)
            compared++;
            Dictionary<string, object> beforeTexts = ShapeTextMap((List<object>)before[j]);
            Dictionary<string, object> nowTexts = ShapeTextMap((List<object>)now[i]);
            foreach (KeyValuePair<string, object> kv in nowTexts)
            {
                string oldT = beforeTexts.ContainsKey(kv.Key) ? (string)beforeTexts[kv.Key] : null;
                string newT = (string)kv.Value;
                if (!string.Equals(oldT, newT, StringComparison.Ordinal))
                {
                    Dictionary<string, object> one = new Dictionary<string, object> {
                        { "slide", i + 1 }, { "shape", kv.Key },
                        { "before", Clip(oldT, 80) }, { "after", Clip(newT, 80) }
                    };
                    if (indexShift != 0) one["slideBefore"] = j + 1;
                    changed.Add(one);
                }
            }
        }
        int pairCount = Math.Min(before.Count, now.Count);
        bool suspectShift = indexShift != 0 && (pairCount == 0 || bestMatches * 2 < pairCount);
        Dictionary<string, object> summary = new Dictionary<string, object> {
            { "slidesBefore", before.Count }, { "slidesNow", now.Count },
            { "slidesAdded", added }, { "slidesRemoved", removed }, { "textChanges", changed.Count },
            { "indexShift", indexShift }, { "suspectShift", suspectShift },
            { "pagesCompared", compared }
        };
        if (shifted) summary["pageKeysMatched"] = bestMatches;
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["since"] = path;
        r["summary"] = summary;
        r["changed"] = changed;
        r["indexShift"] = indexShift;
        r["suspectShift"] = suspectShift;
        r["note"] = indexShift != 0
            ? "text-level diff aligned with indexShift " + indexShift + ": pages inserted/removed before a changed page no longer leak into changed[]; slide numbers below are the CURRENT numbering (slideBefore is the snapshot numbering)"
            : "text-level diff: human edits and agent edits both count; if slides were inserted/removed the page numbers move - check summary.indexShift before trusting per-page before/after";
        return r;
    }

    /// <summary>Page identity for diff alignment: title placeholder text when present, else the
    /// first non-empty text shape.  Whitespace is collapsed and the key clipped so re-wrapped
    /// titles still match; older snapshots have no "ph" key and fall back to shape names.</summary>
    private static string SlideKeyOf(List<object> slideShapes)
    {
        string title = null, first = null;
        foreach (object o in slideShapes)
        {
            Dictionary<string, object> sh = (Dictionary<string, object>)o;
            string text = Convert.ToString(sh["text"], CultureInfo.InvariantCulture);
            string key = NormalizePageKey(text);
            if (key.Length == 0) continue;
            int ph = 0;
            if (sh.ContainsKey("ph"))
            {
                try { ph = Convert.ToInt32(sh["ph"], CultureInfo.InvariantCulture); }
                catch (Exception) { ph = 0; }
            }
            string name = Convert.ToString(sh["name"], CultureInfo.InvariantCulture);
            if (title == null && (ph == 1 || ph == 3 || IsTitleShapeName(name))) title = key;
            if (first == null) first = key;
        }
        if (title != null) return title;
        return first != null ? first : "";
    }

    private static string NormalizePageKey(string text)
    {
        if (text == null) return "";
        StringBuilder sb = new StringBuilder(text.Length);
        bool pendingSpace = false;
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (char.IsWhiteSpace(c)) { if (sb.Length > 0) pendingSpace = true; continue; }
            if (pendingSpace) { sb.Append(' '); pendingSpace = false; }
            sb.Append(c);
        }
        string s = sb.ToString().Trim();
        return s.Length > 80 ? s.Substring(0, 80) : s;
    }

    private static bool PageKeyEquals(string a, string b)
    {
        if (a == null || b == null) return false;
        if (a.Length == 0 || b.Length == 0) return a.Length == b.Length;   // two blank pages "match", a blank vs text does not
        return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>Number of aligned page keys that match for a candidate index shift: now page i
    /// maps to before page i - shift.</summary>
    private static int CountPageKeyMatches(List<string> beforeKeys, List<string> nowKeys, int shift)
    {
        int matches = 0;
        for (int i = 0; i < nowKeys.Count; i++)
        {
            int j = i - shift;
            if (j < 0 || j >= beforeKeys.Count) continue;
            if (PageKeyEquals(beforeKeys[j], nowKeys[i])) matches++;
        }
        return matches;
    }

    private static Dictionary<string, object> ShapeTextMap(List<object> slideShapes)
    {
        Dictionary<string, object> m = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        foreach (object o in slideShapes)
        {
            Dictionary<string, object> sh = (Dictionary<string, object>)o;
            string name = Convert.ToString(sh["name"], CultureInfo.InvariantCulture);
            string key = name;
            int dup = 2;
            while (m.ContainsKey(key)) key = name + "#" + (dup++);
            m[key] = Convert.ToString(sh["text"], CultureInfo.InvariantCulture);
        }
        return m;
    }

    // ------------------------------------------------------------ save / close / quit / finish

    private static object SavePres(Bag a)
    {
        dynamic p = RequirePres(a, true);
        // never write the takeover badge into the file: strip it, save, stamp it back
        int markCount = 0;
        try { markCount = ApplySlideMark(p, false); } catch (Exception) { }
        try
        {
            return SavePresCore(a, p);
        }
        finally
        {
            if (markCount > 0)
            {
                try { ApplySlideMark(p, true); } catch (Exception) { }
                // the file on disk is clean now: record its stats so a later Ctrl+S is detectable
                try { MarkStateSet(Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture)); }
                catch (Exception) { }
            }
        }
    }

    private static object SavePresCore(Bag a, dynamic p)
    {
        string asPath = a.Str("as", null);
        if (asPath == null)
        {
            string full = Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture);
            if (full.Length == 0) throw new Fail("BAD_ARGS", "this presentation has never been saved; use save -As <path>");
            p.Save();
            return new Dictionary<string, object> { { "saved", full } };
        }
        if (asPath.ToLowerInvariant().EndsWith(".pdf", StringComparison.Ordinal))
        {
            // 32 = ppSaveAsPDF
            p.SaveAs(asPath, 32);
            return new Dictionary<string, object> { { "exported", asPath } };
        }
        int format = 24; // ppSaveAsOpenXMLPresentation (.pptx)
        string low = asPath.ToLowerInvariant();
        if (low.EndsWith(".ppt", StringComparison.Ordinal)) format = 1;
        string oldFull = Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture);
        p.SaveAs(asPath, format);
        MarkerRemove(oldFull);
        MarkerSet(FullPathOf(asPath));
        return new Dictionary<string, object> { { "savedAs", asPath } };
    }

    /// <summary>True when the presentation has unsaved changes. Unknown state is treated as
    /// dirty so a close/finish/quit decision can never silently discard work.</summary>
    private static bool IsDirtySafe(dynamic p)
    {
        object v;
        try { v = p.Saved; }
        catch (Exception) { return true; }
        if (v is bool) return !(bool)v;
        if (v is int) { int code = (int)v; return !(code == -1 || code == 1); }
        if (v is short) { int code = (int)(short)v; return !(code == -1 || code == 1); }
        if (v is long) { long code = (long)v; return !(code == -1 || code == 1); }
        // Missing, unexpected or unknown Saved state is treated as dirty.
        return true;
    }

    private static object ClosePres(Bag a)
    {
        string full = FullPathOf(a.Need("doc"));
        bool save = a.Flag("save", false);
        bool discard = a.Flag("discard", false);
        if (save && discard)
            throw new Fail("BAD_ARGS", "close accepts either -Save or -Discard, not both");
        dynamic p = FindOpen(full);
        if (p == null) throw new Fail("NOT_OPEN", "The presentation is not open: " + full);
        bool dirty = IsDirtySafe(p);
        if (dirty && !save && !discard)
            throw new Fail("UNSAVED", "The presentation has unsaved changes: " + full
                + ". Nothing was closed. Pass -Save to save and close, or -Discard to explicitly throw the changes away.");
        bool saved = false;
        // drop the takeover markers BEFORE saving, so `close -Save` never persists them
        try { ApplyTitleMarker(p, false); } catch (Exception) { }
        int markCount = 0;
        try { markCount = ApplySlideMark(p, false); } catch (Exception) { }
        if (save && dirty)
        {
            try { ComRetry(() => { p.Save(); return 0; }); saved = true; }
            catch (Exception e)
            {
                if (markCount > 0) { try { ApplySlideMark(p, true); } catch (Exception) { } }
                throw new Fail("COM_ERROR", "could not save before closing " + full + ": " + Clean(e.Message));
            }
        }
        try { TitleStateSet(full, false); } catch (Exception) { }
        try { MarkStateClear(full); } catch (Exception) { }
        p.Close();
        MarkerRemove(full);   // otherwise a later `open -Doc` of the same path is refused as DOC_CLOSED
        TrayDaemon.Stop("ppt");   // drop the resident hint icon of this app, if any
        dynamic app = App(false, false);
        int left = 0;
        bool leftKnown = false;
        if (app != null)
        {
            object count = TryGet(() => (object)(int)app.Presentations.Count, null);
            if (count is int) { left = (int)count; leftKnown = true; }
        }
        Dictionary<string, object> r = new Dictionary<string, object>();
        r["closed"] = full;
        r["saved"] = saved;
        r["discarded"] = discard;
        if (dirty) r["wasDirty"] = true;
        r["presentationsLeft"] = leftKnown ? left : -1;
        if (app != null && leftKnown && left == 0)
        {
            try { app.Quit(); }
            catch (Exception) { }
            // v1.36: the automation instance is gone - do not keep a dead COM object cached.
            _app = null;
        }
        r["processes"] = ProcessCount("wpp");
        return r;
    }

    // ------------------------------------------------------------ hint
    // Takeover hint for WPS Presentation. Unlike Writer and Spreadsheets there is no writable
    // PER-DOCUMENT window caption here: ActiveWindow.Caption is read-only, and
    // Application.Caption is APP-wide and is printed as "<deck> - <caption>" - writing it
    // replaces the localized product name ("WPS 演示") with whatever we send, so a safe
    // restore would need persisted per-deck state (measured 2026-10-30). The hint therefore
    // stays a tray balloon - the same agent-agnostic mechanism finish uses - and the response
    // says so explicitly so no caller assumes a title was tagged.

    private static bool ShowBalloon(string title, string text)
    {
        try
        {
            if (text == null) text = "";
            if (text.Length > 240) text = text.Substring(0, 240);
            using (NotifyIcon ni = new NotifyIcon())
            {
                ni.Icon = SystemIcons.Information;
                ni.Visible = true;
                ni.BalloonTipTitle = title;
                ni.BalloonTipText = text;
                ni.ShowBalloonTip(6000);
                DateTime end = DateTime.Now.AddSeconds(4);
                while (DateTime.Now < end) { Application.DoEvents(); Thread.Sleep(50); }
                ni.Visible = false;
            }
            return true;
        }
        catch (Exception) { return false; }
    }

    private static bool PlayAsterisk()
    {
        try { System.Media.SystemSounds.Asterisk.Play(); Thread.Sleep(300); return true; }
        catch (Exception) { return false; }
    }

    // ------------------------------------------------------------ window title marker
    // WPS Presentation gives no writable per-document caption (ActiveWindow.Caption is read-only and
    // Application.Caption does not repaint the frame), but the real frame window - class
    // PP12FrameClass, owned by the shared wps.exe frame host - still accepts SetWindowText.
    // Measured 2026-11-02: the prefix survives COM edits, slide switches and idle; WPS resets the
    // title when the user switches to another tab, so the marker can never show on the wrong deck.
    private const string TitleTag = "\u3014AI\u63a5\u7ba1\u4e2d\u3015";
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetWindowText(IntPtr h, string s);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);

    private const string MarkShapeName = "woc-ai-takeover-mark";

    /// <summary>Delete every takeover badge (by name) from a shape collection.</summary>
    private static void DeleteSlideMarks(dynamic shapes)
    {
        try
        {
            int n = (int)shapes.Count;
            for (int k = n; k >= 1; k--)
            {
                dynamic sh = null;
                try { sh = shapes.Item(k); } catch (Exception) { continue; }
                string nm = Convert.ToString(TryGet(() => (object)sh.Name, ""), CultureInfo.InvariantCulture);
                if (string.Equals(nm, MarkShapeName, StringComparison.Ordinal))
                {
                    try { sh.Delete(); } catch (Exception) { }
                }
            }
        }
        catch (Exception) { }
    }

    /// <summary>An in-deck takeover badge: a small pill drawn on EVERY slide, because the WPS tab is
    /// custom-drawn from the file name and cannot show the OS title.
    /// Measured 2026-11-02: a badge on the slide master is hidden by any full-bleed picture
    /// (the deck's cover slide) since master shapes sit behind slide shapes - so the pill is
    /// stamped per slide instead (topmost shape, visible in edit view and in the slide show).
    /// Returns the number of slides carrying the badge.</summary>
    private static int ApplySlideMark(dynamic p, bool on)
    {
        try
        {
            double slideW = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideWidth, (object)960.0), CultureInfo.InvariantCulture);
            double slideH = Convert.ToDouble(TryGet(() => (object)p.PageSetup.SlideHeight, (object)540.0), CultureInfo.InvariantCulture);
            double markW = Math.Round(slideW * 0.138, 2), markH = Math.Round(slideH * 0.048, 2);
            if (markW < 90) markW = 90;
            if (markH < 18) markH = 18;
            double left = Math.Round(slideW - markW - slideW * 0.0125, 2);
            if (left < 12) left = 12;
            double top = Math.Round(slideH * 0.022, 2);
            if (top < 8) top = 8;

            // remember where the user is looking, so stamping never moves the view
            // (View.CurrentShowPosition is empty on WPS 12; Selection.SlideRange reports the real slide)
            int pos = 0;
            try { pos = (int)p.Windows[1].Selection.SlideRange.SlideIndex; } catch (Exception) { }

            dynamic master = null;
            try { master = p.SlideMaster; } catch (Exception) { }
            if (master != null) DeleteSlideMarks(master.Shapes);   // legacy master badge from the v1.27 draft

            int slides = 0;
            try { slides = (int)p.Slides.Count; } catch (Exception) { return 0; }
            int marked = 0;
            for (int i = 1; i <= slides; i++)
            {
                try
                {
                    dynamic sl = p.Slides[i];
                    dynamic shapes = sl.Shapes;
                    DeleteSlideMarks(shapes);
                    if (!on) continue;
                    dynamic shape = shapes.AddShape(5, left, top, markW, markH);   // msoShapeRoundedRectangle
                    shape.Name = MarkShapeName;
                    // the theme's default shape style can bring a gradient / transparency with it
                    // (measured: the pill washed out on a plain white deck), so force a solid fill
                    try { shape.Fill.Solid(); } catch (Exception) { }
                    try { shape.Fill.Visible = -1; } catch (Exception) { }
                    try { shape.Fill.ForeColor.RGB = 0x227EE6; } catch (Exception) { }   // BGR for orange
                    try { shape.Fill.Transparency = 0; } catch (Exception) { }
                    try { shape.Line.Visible = 0; } catch (Exception) { }
                    try { shape.Shadow.Visible = 0; } catch (Exception) { }
                    dynamic tf = shape.TextFrame;
                    try { tf.MarginLeft = 0; tf.MarginRight = 0; tf.MarginTop = 0; tf.MarginBottom = 0; } catch (Exception) { }
                    try { tf.WordWrap = 0; } catch (Exception) { }
                    try { tf.VerticalAnchor = 3; } catch (Exception) { }          // msoAnchorMiddle
                    dynamic tr = tf.TextRange;
                    tr.Text = TitleTag;
                    try { tr.Font.Size = Math.Round(markH * 0.46, 1); } catch (Exception) { }
                    tr.Font.Bold = -1;
                    tr.Font.Color.RGB = 0xFFFFFF;
                    try { tr.ParagraphFormat.Alignment = 2; } catch (Exception) { }   // msoAlignCenter
                    marked++;
                }
                catch (Exception) { }
            }

            if (pos > 0)
            {
                try { p.Windows[1].View.GotoSlide(pos); } catch (Exception) { }
            }
            try
            {
                dynamic app = p.Application;
                dynamic actWin = app.ActiveWindow;
                if (actWin != null) actWin.Selection.Unselect();
            }
            catch (Exception) { }
            return marked;
        }
        catch (Exception) { return 0; }
    }

    // ------------------------------------------------- slide-mark integrity (v1.28)
    // The badge is deck CONTENT, so a manual Ctrl+S writes it into the file and no COM-level guard
    // can stop that. Instead we remember the file stats we last saw while the badge was on screen
    // and, on the next command, notice that the file was written behind our back: strip the badge,
    // save again, put the badge back and say so (badgeRepaired). Same strip -> save -> re-stamp
    // dance `save`/`export`/`close -Save` already do.

    private static string MarkStateDir()
    {
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                  "wps-office-cooperate", "ppt-slide-mark");
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static string MarkStatePath(string full)
    {
        return Path.Combine(MarkStateDir(), DocKey(full) + ".json");
    }

    private static Dictionary<string, object> MarkStateGet(string full)
    {
        try
        {
            string p = MarkStatePath(full);
            if (!File.Exists(p)) return null;
            return Json.Parse(File.ReadAllText(p, Encoding.UTF8)) as Dictionary<string, object>;
        }
        catch (Exception) { return null; }
    }

    /// <summary>Record the deck file's current stats, i.e. "this is what the file looks like while a
    /// badge is on screen". A later difference means somebody saved the deck with the badge in it.</summary>
    private static void MarkStateSet(string full)
    {
        try
        {
            if (full == null || full.Length == 0) return;
            if (!File.Exists(full)) { MarkStateClear(full); return; }
            FileInfo fi = new FileInfo(full);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["full"] = full;
            d["at"] = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
            d["mtimeUtc"] = fi.LastWriteTimeUtc.ToString("o", CultureInfo.InvariantCulture);
            d["size"] = fi.Length;
            File.WriteAllText(MarkStatePath(full), Json.Write(d), new UTF8Encoding(false));
        }
        catch (Exception) { }
    }

    private static void MarkStateClear(string full)
    {
        try
        {
            if (full == null || full.Length == 0) return;
            string p = MarkStatePath(full);
            if (File.Exists(p)) File.Delete(p);
        }
        catch (Exception) { }
    }

    /// <summary>If the deck was saved while the badge was in it, remove the badge from the file.</summary>
    private static void EnsureSlideMarkIntegrity(Bag a)
    {
        try
        {
            string doc = a.Str("doc", null);
            if (doc == null || doc.Length == 0) return;
            string full = FullPathOf(doc);
            Dictionary<string, object> st = MarkStateGet(full);
            if (st == null) return;
            if (!File.Exists(full)) return;   // deck may be open-but-never-saved; keep the state

            FileInfo fi = new FileInfo(full);
            string recMtime = "";
            long recSize = -1;
            try { if (st.ContainsKey("mtimeUtc")) recMtime = Convert.ToString(st["mtimeUtc"], CultureInfo.InvariantCulture); }
            catch (Exception) { }
            try { if (st.ContainsKey("size")) recSize = Convert.ToInt64(st["size"], CultureInfo.InvariantCulture); }
            catch (Exception) { }
            bool same = string.Equals(recMtime, fi.LastWriteTimeUtc.ToString("o", CultureInfo.InvariantCulture), StringComparison.Ordinal)
                        && recSize == fi.Length;
            if (same) return;   // the file on disk is the one we recorded: badge still only on screen

            dynamic p = FindOpen(full);
            if (p == null) return;   // closed for now: repair on the next command that touches it

            // Strip whatever badge is still in the in-memory deck. Careful: an external save (the
            // user's Ctrl+S, or our own raw-COM test) can leave this client's object graph out of
            // sync with the file, so "no badge found in memory" does NOT mean the file is clean -
            // the save below is what actually rewrites the file without the badge.
            int had = 0;
            try { had = ApplySlideMark(p, false); } catch (Exception) { }

            bool ro = false;
            try { ro = (int)p.ReadOnly != 0; } catch (Exception) { }
            if (ro)
            {
                try { ApplySlideMark(p, true); } catch (Exception) { }
                Note("badgeDirty", "the deck was saved while the takeover badge was in it, but the file is read-only -"
                    + " run hint -Clear and save again before delivering it");
                return;
            }
            try { ComRetry(() => { p.Save(); return 0; }); }
            catch (Exception e)
            {
                try { ApplySlideMark(p, true); } catch (Exception) { }
                Note("badgeRepairFailed", "stripped the takeover badge but could not save the repaired file: " + Clean(e.Message));
                return;
            }
            int again = 0;
            try { again = ApplySlideMark(p, true); } catch (Exception) { }
            MarkStateSet(full);
            Note("badgeRepaired", "the deck had been saved (Ctrl+S) with the takeover badge; the badge was removed, the file"
                + " re-saved, and the badge put back on screen");
            Note("badgeMarksRemoved", had);
            Note("slideMarkCount", again);
        }
        catch (Exception) { }
    }

    private static IntPtr FrameFor(string presName)
    {
        IntPtr found = IntPtr.Zero;
        string want = presName ?? "";
        EnumWindowsProc cb = delegate(IntPtr h, IntPtr l)
        {
            StringBuilder cls = new StringBuilder(64);
            GetClassName(h, cls, cls.Capacity);
            if (!string.Equals(cls.ToString(), "PP12FrameClass", StringComparison.Ordinal)) return true;
            if (!IsWindowVisible(h)) return true;
            StringBuilder tb = new StringBuilder(1024);
            GetWindowText(h, tb, tb.Capacity);
            string title = tb.ToString();
            if (title.Length == 0) return true;
            if (want.Length > 0 && title.IndexOf(want, StringComparison.OrdinalIgnoreCase) < 0) return true;
            found = h;
            return false;
        };
        EnumWindows(cb, IntPtr.Zero);
        GC.KeepAlive(cb);
        return found;
    }

    /// <summary>Prefix / strip the takeover tag on the real frame title. Returns false when the
    /// deck is not the active tab (WPS has already reset the title to the other document).</summary>
    private static bool ApplyTitleMarker(dynamic p, bool on)
    {
        try
        {
            string name = Convert.ToString(TryGet(() => (object)p.Name, ""), CultureInfo.InvariantCulture);
            if (name.Length == 0) return false;
            IntPtr h = FrameFor(name);
            if (h == IntPtr.Zero) return false;
            StringBuilder tb = new StringBuilder(1024);
            GetWindowText(h, tb, tb.Capacity);
            string title = tb.ToString();
            if (on)
            {
                if (title.StartsWith(TitleTag, StringComparison.Ordinal)) return true;
                SetWindowText(h, TitleTag + " " + title);
                return true;
            }
            if (title.StartsWith(TitleTag + " ", StringComparison.Ordinal))
                SetWindowText(h, title.Substring(TitleTag.Length + 1));
            return true;
        }
        catch (Exception) { return false; }
    }

    private static string TitleStatePath()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "wps-office-cooperate", "ppt-title-hint.json");
    }
    private static bool TitleStateGet(string full)
    {
        try
        {
            Dictionary<string, object> m = Json.Parse(File.ReadAllText(TitleStatePath(), Encoding.UTF8)) as Dictionary<string, object>;
            if (m != null && m.ContainsKey(full.ToLowerInvariant())) return Convert.ToInt32(m[full.ToLowerInvariant()], CultureInfo.InvariantCulture) == 1;
        }
        catch (Exception) { }
        return false;
    }
    private static void TitleStateSet(string full, bool on)
    {
        IDisposable g = WocLocks.State(3000);
        try
        {
            Dictionary<string, object> m = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            try
            {
                Dictionary<string, object> old = Json.Parse(File.ReadAllText(TitleStatePath(), Encoding.UTF8)) as Dictionary<string, object>;
                if (old != null) m = old;
            }
            catch (Exception) { }
            m[full.ToLowerInvariant()] = on ? 1 : 0;
            Directory.CreateDirectory(Path.GetDirectoryName(TitleStatePath()));
            string tmp = TitleStatePath() + ".tmp";
            File.WriteAllText(tmp, Json.Write(m), new UTF8Encoding(false));
            File.Copy(tmp, TitleStatePath(), true);
            try { File.Delete(tmp); } catch (Exception) { }
        }
        catch (Exception) { }
        finally { if (g != null) g.Dispose(); }
    }

    /// <summary>v1.36: repair a hidden Presentation window. WPS's own close path can crash and come
    /// back with the frame chrome up but the document window hidden (Application.Visible false) -
    /// the user sees an empty grey window and calls it "stuck". Every request that may touch the
    /// app repairs that first, so the next agent command un-sticks what the host broke.</summary>
    private static void HealWindow()
    {
        try
        {
            if (HintLease.HintOff()) { HintLease.Trace("ppt", "heal skipped (hints disabled)"); return; }   // v1.37 A/B switch: no automatic UI writes at all
            // v1.38: the resident loop detaches COM between requests, so attach again here.
            dynamic app = App(false, false);
            if (app == null) return;
            bool visible;
            try { visible = (bool)app.Visible; } catch (Exception) { return; }
            if (visible) return;
            int n;
            try { n = (int)app.Presentations.Count; } catch (Exception) { return; }
            if (n <= 0) return;
            try { app.Visible = true; } catch (Exception) { return; }
            try
            {
                dynamic p = app.ActivePresentation;
                if (p != null)
                {
                    int wins = 0;
                    try { wins = (int)p.Windows.Count; } catch (Exception) { }
                    if (wins == 0) { try { p.NewWindow(); } catch (Exception) { } }
                    try { p.Windows(1).Activate(); } catch (Exception) { }
                }
            }
            catch (Exception) { }
            Console.Error.WriteLine("woc-helper: repaired a hidden presentation window (v1.36)");
        }
        catch (Exception) { }
    }

    /// <summary>Re-apply the marker on later commands: WPS drops it when the user switches tabs.</summary>
    private static void EnsureTitleMarker(Bag a)
    {
        try
        {
            if (HintLease.HintOff()) return;   // v1.37 master switch
            string doc = a.Str("doc", null);
            if (doc == null) return;
            string full = FullPathOf(doc);
            if (!TitleStateGet(full)) return;
            dynamic app = App(false, false);
            if (app == null) return;
            dynamic act = null;
            try { act = app.ActivePresentation; } catch (Exception) { return; }
            string actFull = Convert.ToString(TryGet(() => (object)act.FullName, ""), CultureInfo.InvariantCulture);
            if (!string.Equals(actFull, full, StringComparison.OrdinalIgnoreCase)) return;
            ApplyTitleMarker(act, true);
        }
        catch (Exception) { }
    }

    // ------------------------------------------------------------ hint lease (v1.35)
    // The frame-title marker and the per-slide badge are the VISIBLE hint; the intent registry is
    // TitleState (ppt-title-hint.json). The resident helper calls this when the agent's lease
    // expires and on its way out (shared/HintLease.cs), so a session that simply stops - chat
    // ended, model error, host killed - cannot leave a window branded as taken over.
    // Nothing is written to the deck here: the badge is deck CONTENT, so it is only taken out of
    // memory (and its repair state dropped) - never saved.
    private static void ReleaseHints()
    {
        try { TrayDaemon.Stop("ppt"); } catch (Exception) { }
        // v1.37 master switch: with the mark off there is nothing to take off.
        if (HintLease.HintOff())
        {
            HintLease.Trace("ppt", "release skipped (hints disabled)");
            return;
        }
        HintLease.Trace("ppt", "release start");
        dynamic app = null;
        try { app = App(false, false); } catch (Exception) { }
        if (app == null) return;
        int n = 0;
        try { n = (int)app.Presentations.Count; } catch (Exception) { return; }
        for (int k = 1; k <= n; k++)
        {
            try
            {
                dynamic p = app.Presentations.Item(k);
                string full = Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture);
                if (full.Length == 0) continue;
                // TitleState is kept ON deliberately: it is the INTENT, not the mark. The next
                // request re-applies the prefix through EnsureTitleMarker, so a session that only
                // paused comes back branded instead of silently unbranded.
                if (TitleStateGet(full)) ApplyTitleMarker(p, false);
                // The badge is in-memory deck content: strip it, but only when MarkState says a
                // badge was stamped - that snapshot is written by MarkStateSet right after
                // stamping, so null means "no badge in this deck" and the slide walk (expensive:
                // every slide, plus a view move/restore) can be skipped. Dropping the snapshot
                // keeps the next command from "repairing" a badge nobody ever saved. Never save.
                if (MarkStateGet(full) != null)
                {
                    ApplySlideMark(p, false);
                    MarkStateClear(full);   // no badge left, nothing to repair later
                }
            }
            catch (Exception) { }
        }
        HintLease.Trace("ppt", "release done");
    }

    private static object HintCmd(Bag a)
    {
        dynamic p = RequirePres(a, false);
        bool clear = a.Flag("clear", false);
        string name = Convert.ToString(TryGet(() => (object)p.Name, ""), CultureInfo.InvariantCulture);
        string text = a.Str("text", null);
        if (text == null)
            text = clear
                ? "\u5df2\u7ed3\u675f\u534f\u4f5c\u300a" + name + "\u300b\u3002"   // 已结束协作《...》。
                : "\u5df2\u63a5\u7ba1\u300a" + name + "\u300b\uff1a\u6539\u52a8\u4f1a\u76f4\u63a5\u5199\u5165\u6f14\u793a\u6587\u7a3f\uff0c\u6539\u4e86\u54ea\u51e0\u9875\u6211\u4f1a\u7528 diff \u544a\u8bc9\u4f60\u3002"; // 已接管《...》：改动会直接写入演示文稿…

        Dictionary<string, object> r = new Dictionary<string, object>();
        r["name"] = name;
        r["cleared"] = clear;
        // v1.37 master switch: answer explicitly, but write nothing into the deck / title / tray.
        if (!clear && HintLease.HintOff())
        {
            r["disabled"] = true;
            r["captionSupported"] = false;
            r["titleMarked"] = false;
            r["slideMarked"] = false;
            r["note"] = "Takeover hints are disabled (hint-off.txt / WOC_HINT_OFF, v1.37): nothing is written into WPS.";
            HintLease.Trace("ppt", "hint skipped (disabled)");
            return r;
        }
        bool titleMarked = false;
        string full = Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture);
        try
        {
            titleMarked = ApplyTitleMarker(p, !clear);
            if (full.Length > 0) TitleStateSet(full, !clear);
        }
        catch (Exception) { }
        r["captionSupported"] = false;   // COM caption stays read-only
        r["titleMarked"] = titleMarked;  // the real marker is a Win32 SetWindowText on the frame
        // v1.28: the slide badge is deck CONTENT (a manual Ctrl+S writes it into the file), so it is
        // opt-in. Default: window title + balloon + optional tray only, zero document changes.
        bool wantSlideMark = !clear && a.Flag("slideMark", false);
        int slideMarkCount = 0;
        try
        {
            // false covers both -Clear and -NoSlideMark: either way no badge may stay behind
            slideMarkCount = ApplySlideMark(p, wantSlideMark);
        }
        catch (Exception) { }
        r["slideMarked"] = slideMarkCount > 0;
        if (slideMarkCount > 0) r["slideMarkCount"] = slideMarkCount;
        try
        {
            if (slideMarkCount > 0) MarkStateSet(full);
            else if (full.Length > 0) MarkStateClear(full);
        }
        catch (Exception) { }
        r["limitation"] = titleMarked
            ? "the per-document caption is read-only in COM, so the marker is written on the real window frame"
              + " (class PP12FrameClass); WPS clears it when you switch to another tab and the next command re-applies it"
            : "no visible frame matched this deck (it may not be the active tab); the tray balloon is the only signal";
        if (slideMarkCount > 0)
            r["slideMarkWarning"] = "the badge is deck content: if the user presses Ctrl+S it is written into the file."
                + " Call finish (or hint -Clear) before the deck is saved or delivered; should the file get saved anyway,"
                + " the next command strips the badge, re-saves and reports badgeRepaired:true";
        if (!clear && slideMarkCount == 0)
            r["inAppHint"] = "nothing was written into the deck (default). The WPS Presentation tab is custom-drawn from the"
                + " file name, so the OS title is only visible in the taskbar / Alt+Tab. Pass -SlideMark to stamp the"
                + " in-app badge on every slide - it is deck content, so it has to be cleared again (finish / hint -Clear)"
                + " before the deck is saved or handed over";

        bool quiet = a.Flag("quiet", false);
        bool toast = !quiet && a.Flag("toast", !clear);
        if (toast) toast = ShowBalloon("WPS \u6f14\u793a AI \u52a9\u624b", text);  // WPS 演示 AI 助手
        r["toast"] = toast;

        bool sound = !quiet && a.Flag("sound", false);
        if (sound) sound = PlayAsterisk();
        r["sound"] = sound;

        // resident tray icon (opt-in) - for Presentation this is the ONLY persistent visual
        // channel: no writable caption, no status bar.
        if (clear) r["trayStopped"] = TrayDaemon.Stop("ppt");
        else if (a.Flag("tray", false))
            r["tray"] = TrayDaemon.Start("ppt", Convert.ToString(TryGet(() => (object)p.FullName, ""), CultureInfo.InvariantCulture),
                                         "\u3014AI\u3015 " + name, text, a.Str("wrapper", null));
        r["processes"] = ProcessCount("wpp");
        return r;
    }

    private static object FinishCmd(Bag a)
    {
        // Notification only. Never touches the presentation (there is no good
        // "status line" spot on a slide; writing one would pollute the deck).
        string note = a.Str("note", "");
        string timeText = DateTime.Now.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);
        string text = "\u2705 AI \u5df2\u5b8c\u6210 " + timeText + (note.Length > 0 ? " | " + note : "");
        string docArg = a.Str("doc", null);
        string targetFull = "";
        bool targetRequested = docArg != null && docArg.Trim().Length > 0;
        if (targetRequested) targetFull = FullPathOf(docArg.Trim());
        // Clear the takeover markers on the deck this call names - never on whatever tab
        // happens to be active. A closed/missing -Doc is reported and skipped.
        dynamic target = null;
        if (targetRequested)
        {
            try { target = FindOpen(targetFull); } catch (Exception) { target = null; }
        }
        try { if (target != null) ApplySlideMark(target, false); }
        catch (Exception) { }
        string finishedPath = "";
        try
        {
            if (target != null)
            {
                ApplyTitleMarker(target, false);
                finishedPath = Convert.ToString(TryGet(() => (object)target.FullName, targetFull), CultureInfo.InvariantCulture);
                TitleStateSet(finishedPath, false);
                MarkStateClear(finishedPath);   // no badge left, nothing to repair later
            }
        }
        catch (Exception) { }

        Dictionary<string, object> r = new Dictionary<string, object>();
        bool quiet = a.Flag("quiet", false);
        bool toast = !quiet && a.Flag("toast", true);
        if (toast)
        {
            try
            {
                string t = text;
                if (t.Length > 240) t = t.Substring(0, 240);
                using (NotifyIcon ni = new NotifyIcon())
                {
                    ni.Icon = SystemIcons.Information;
                    ni.Visible = true;
                    ni.BalloonTipTitle = "WPS \u6f14\u793a AI \u52a9\u624b";  // WPS 演示 AI 助手
                    ni.BalloonTipText = t;
                    ni.ShowBalloonTip(6000);
                    DateTime end = DateTime.Now.AddSeconds(4);
                    while (DateTime.Now < end) { Application.DoEvents(); Thread.Sleep(50); }
                    ni.Visible = false;
                }
            }
            catch (Exception) { toast = false; }
        }
        r["toast"] = toast;
        bool sound = !quiet && a.Flag("sound", true);
        if (sound)
        {
            try { System.Media.SystemSounds.Asterisk.Play(); }
            catch (Exception) { sound = false; }
            Thread.Sleep(300);
        }
        r["sound"] = sound;
        bool found = target != null;
        r["skipped"] = !found;
        if (found)
        {
            r["target"] = finishedPath;
            r["trayStopped"] = TrayDaemon.Stop("ppt");
            r["note"] = "finish touches nothing in the deck; save before finishing if the work should persist";
        }
        else if (targetRequested)
        {
            r["doc"] = targetFull;
            r["reason"] = "NOT_OPEN";
            r["trayStopped"] = false;
            r["note"] = "finish skipped: the presentation is not open: " + targetFull
                + " - nothing was changed and no other presentation was touched";
        }
        else
        {
            r["reason"] = "NO_DOC";
            r["trayStopped"] = false;
            r["note"] = "finish skipped: pass -Doc <path>; finish never falls back to the active presentation";
        }
        return r;
    }

    private static object QuitAll(Bag a)
    {
        dynamic app = App(false, false);
        if (app == null) return new Dictionary<string, object> { { "processes", ProcessCount("wpp") } };
        object count = TryGet(() => (object)(int)app.Presentations.Count, null);
        if (!(count is int))
            throw new Fail("QUIT_REFUSED",
                "Refusing to quit WPS Presentation: could not verify that no presentation is open; nothing was closed or quit.");
        int n = (int)count;
        if (n != 0)
            throw new Fail("QUIT_REFUSED",
                "Refusing to quit WPS Presentation: " + n + " presentation(s) are open. Ownership is not inferred from earlier attachments; nothing was closed or quit.");
        try { app.Quit(); }
        catch (Exception) { }
        _app = null;   // v1.36: quit() leaves the cached object dead; drop it now
        return new Dictionary<string, object> { { "processes", ProcessCount("wpp") } };
    }
}
