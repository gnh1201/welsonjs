// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
// Tests for WelsonJS.TranspilerService; see README.md and run-tests.sh.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using WelsonJS.ManagedObject;

delegate void Cb(string source, string level, string message, string data);

class FakeStream
{
    string text; int pos;
    public FakeStream(string t) { text = t; }
    public int Touched;
    public bool AtEndOfStream { get { Touched++; return pos >= text.Length; } }
    public string Read(int n) { Touched++; string r = text.Substring(pos, Math.Min(n, text.Length - pos)); pos += r.Length; return r; }
}

class FakeExec
{
    public int Status = 1, ExitCode = 0;
    public FakeStream StdOut = new FakeStream(""), StdErr = new FakeStream("");
}

class HangStream
{
    public bool AtEndOfStream { get { return false; } }
    public string Read(int n) { Thread.Sleep(Timeout.Infinite); return ""; }
}

class HangExec
{
    public int Status = 1, ExitCode = 1;
    public HangStream StdOut = new HangStream(), StdErr = new HangStream();
}

// Standard output never returns; standard error has the compiler's message.
class StdoutHangExec
{
    public int Status = 1, ExitCode = 1;
    public HangStream StdOut = new HangStream();
    public FakeStream StdErr = new FakeStream("compiler said this");
}

static class Tests
{
    static int failed, passed;
    static void Check(bool ok, string name) { if (ok) passed++; else { failed++; Console.WriteLine("FAIL " + name); } }

    // Set in Main: a scratch folder, the copy of pas2js in it, and that copy's SHA-256.
    static string Dir, Bin, Hash;
    const string Args = "-Tnodejs -Pecmascript5 -Jc -Jirtl.js \"-FU{outdir}\" \"-FE{outdir}\" {source}";

    static string Section(string name, string ext, string exe, string sha, string extra)
    {
        return "[" + name + "]\nExtensions=" + ext + "\nExecutable=" + exe + "\nSha256=" + sha + "\nArguments=" + Args + "\nOutput={outdir}/{name}.js\n" + extra + "\n";
    }

    static TranspilerService Service(string ini)
    {
        File.WriteAllText(Dir + "/transpilers.ini", ini);
        var svc = new TranspilerService();
        svc.Initialize(Dir);
        return svc;
    }

    // The first token of a plan command line, using the same quoting as TranspilerService.Quote.
    static void SplitLaunch(string commandLine, out string file, out string rest)
    {
        if (commandLine.Length == 0 || commandLine[0] != '"')
        {
            int sp = commandLine.IndexOf(' ');
            file = sp < 0 ? commandLine : commandLine.Substring(0, sp);
            rest = sp < 0 ? "" : commandLine.Substring(sp + 1);
            return;
        }
        var b = new StringBuilder();
        int i = 1, slashes = 0;
        while (i < commandLine.Length)
        {
            char c = commandLine[i++];
            if (c == '\\') { slashes++; continue; }
            if (c == '"')
            {
                b.Append('\\', slashes / 2);
                if ((slashes % 2) == 1) { b.Append('"'); slashes = 0; continue; }
                break;
            }
            if (slashes > 0) { b.Append('\\', slashes); slashes = 0; }
            b.Append(c);
        }
        file = b.ToString();
        if (i < commandLine.Length && commandLine[i] == ' ') i++;
        rest = commandLine.Substring(i);
    }

    // {outdir} from the expanded -FU argument (quoted when the path contains a space).
    static string PlanOutDir(TranspilePlan plan)
    {
        int i = plan.CommandLine.IndexOf("-FU");
        if (i < 0) return "";
        string tail = plan.CommandLine.Substring(i + 3);
        if (i > 0 && plan.CommandLine[i - 1] == '"')
        {
            int end = tail.IndexOf('"');
            return end < 0 ? tail : tail.Substring(0, end);
        }
        int sp = tail.IndexOf(' ');
        return sp < 0 ? tail : tail.Substring(0, sp);
    }

    // What app.js does with Exec, on Linux: run the plan's command line, wrap the result in a FakeExec.
    static FakeExec Run(TranspilePlan plan)
    {
        string file, args;
        SplitLaunch(plan.CommandLine, out file, out args);
        var psi = new ProcessStartInfo(file, args);
        psi.WorkingDirectory = plan.WorkingDirectory; psi.UseShellExecute = false; psi.RedirectStandardOutput = true; psi.RedirectStandardError = true;
        var p = Process.Start(psi);
        // Both pipes at once: reading one to the end first deadlocks once the other fills.
        string stdout = "", stderr = "";
        Exception outError = null, errError = null;
        Thread outThread = new Thread(delegate() { try { stdout = p.StandardOutput.ReadToEnd(); } catch (Exception ex) { outError = ex; } });
        Thread errThread = new Thread(delegate() { try { stderr = p.StandardError.ReadToEnd(); } catch (Exception ex) { errError = ex; } });
        outThread.Start(); errThread.Start();
        outThread.Join(); errThread.Join();
        p.WaitForExit();
        if (outError != null) throw outError;
        if (errError != null) throw errError;
        var e = new FakeExec();
        e.StdOut = new FakeStream(stdout); e.StdErr = new FakeStream(stderr);
        e.ExitCode = p.ExitCode; e.Status = 1;
        return e;
    }

    static bool Locked(string path)
    {
        try { using (new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) { } return false; }
        catch (IOException) { return true; }
    }

    // Usage: TranspilerServiceTests.exe <scratch folder> <pas2js folder with bin/pas2js, bin/pas2js.cfg and packages>
    // Run it through run-tests.sh, which also sets XDG_CONFIG_HOME to a folder of its own.
    static int Main(string[] args)
    {
        if (args.Length != 2) { Console.WriteLine("usage: TranspilerServiceTests.exe <scratch folder> <pas2js folder>"); return 2; }
        Dir = Path.GetFullPath(args[0]); Bin = Dir + "/bin/pas2js.exe";
        TranspilerService.PosixPathsForTests = true;
        Directory.CreateDirectory(Dir + "/bin"); Directory.CreateDirectory(Dir + "/links");
        string L = Path.GetFullPath(args[1]);
        File.Copy(L + "/bin/pas2js", Bin, true); File.Copy(L + "/bin/pas2js.cfg", Dir + "/bin/pas2js.cfg", true);
        using (var sha = System.Security.Cryptography.SHA256.Create())
        using (var fs = File.OpenRead(Bin))
        {
            var sb = new StringBuilder();
            foreach (byte b in sha.ComputeHash(fs)) sb.Append(b.ToString("x2"));
            Hash = sb.ToString();
        }
        // pas2js.cfg finds rtl.js and the packages relative to its folder: link everything next to bin
        foreach (string entry in Directory.GetFileSystemEntries(L))
        {
            string leaf = Path.GetFileName(entry);
            if (leaf != "bin" && !File.Exists(Dir + "/" + leaf) && !Directory.Exists(Dir + "/" + leaf)) Process.Start("ln", "-s " + TranspilerService.Quote(entry) + " " + TranspilerService.Quote(Dir + "/" + leaf)).WaitForExit();
        }
        Process.Start("chmod", "+x " + TranspilerService.Quote(Bin)).WaitForExit();
        File.WriteAllText(Dir + "/hello.pas", "program hello; begin WriteLn('Hello from TranspilerService'); end.");
        File.WriteAllText(Dir + "/unit1.pas", "unit unit1; interface implementation end.");
        File.WriteAllText(Dir + "/broken.pas", "program broken; begin WriteLn(undefinedthing); end.");
        File.WriteAllText(Dir + "/per%cent.pas", "program p; begin end.");
        foreach (string x in new string[] { "bad", "inv", "lnk", "esc", "mod", "unk" }) File.WriteAllText(Dir + "/x." + x, "");
        if (File.Exists(Dir + "/links/p2j.exe")) File.Delete(Dir + "/links/p2j.exe");
        Process.Start("ln", "-s " + TranspilerService.Quote(Bin) + " " + TranspilerService.Quote(Dir + "/links/p2j.exe")).WaitForExit();

        Parsing();
        IniProfile();
        Helpers();
        PrepareAndCollect();
        Callbacks();
        Review();
        Console.WriteLine(passed + " passed, " + failed + " failed");
        return failed == 0 ? 0 : 1;
    }

    static void Parsing()
    {
        string h = Hash;
        var errors = new List<string>();
        var e = TranspilerService.Parse(
            "; comment\n[ok]\nExtensions=.pas, PP\nExecutable=/x/a.exe\nSha256=" + h.ToUpperInvariant() + "\nArguments=-a \"b c\" {source}\nTimeout=7\nModule=PAS2JS\n"
            + "[nosha]\nExtensions=.a1\nExecutable=/x/a.exe\nArguments={source}\n"
            + "[badext]\nExtensions=.foo.bar\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source}\n"
            + "[js]\nExtensions=.js\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source}\n"
            + "[unk]\nExtensions=.a2\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source}\nModule=nosuch\n"
            + "[t0]\nExtensions=.a3\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source}\nTimeout=601\n"
            + "[noexe]\nExtensions=.a4\nExecutable=/x/a.bat\nSha256=" + h + "\nArguments={source}\n"
            + "[unc]\nExtensions=.a5\nExecutable=\\\\srv\\s\\a.exe\nSha256=" + h + "\nArguments={source}\n"
            + "[quote]\nExtensions=.a6\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments=\"{source}\n"
            + "[bad header\nstray\n", "/etc/transpilers.ini", errors);
        Check(e[0].Error == null && e[0].Extensions.Count == 2 && e[0].Extensions[1] == ".pp" && e[0].Sha256 == h && e[0].TimeoutSeconds == 7 && e[0].Module == "pas2js" && e[0].Arguments.Count == 3 && e[0].Arguments[1] == "b c" && e[0].Output == "{outdir}\\{name}.js" && e[0].WorkingDirectory == "{sourcedir}", "valid section");
        string[] expect = { "Sha256 is required", "invalid extension", "invalid extension", "unknown Module", "Timeout must be", "local .exe", "local path", "unbalanced quote" };
        for (int i = 0; i < expect.Length; i++)
            Check(e[i + 1].Error != null && e[i + 1].Error.Contains(expect[i]), "invalid section " + (i + 1) + ": " + e[i + 1].Error);
        Check(errors.Count == 2, "header and stray line reported: " + errors.Count);
        // review fixes: a typo does not unclaim the other extensions; unknown placeholders are config errors
        var e2 = TranspilerService.Parse(
            "[tg]\nExtensions=.tar.gz,.pas,.pp\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source}\n"
            + "[ph]\nExtensions=.b1\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={sorce}\n"
            + "[ph2]\nExtensions=.b2\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source}\nOutput={output}\n"
            + "[ph3]\nExtensions=.b3\nExecutable=/x/a.exe\nSha256=" + h + "\nArguments={source} {output} {exedir}\nWorkingDirectory={outdir}\n", "/etc/t.ini", new List<string>());
        Check(e2[0].Error != null && e2[0].Extensions.Count == 2 && e2[0].Extensions[0] == ".pas" && e2[0].Extensions[1] == ".pp", "typo keeps .pas and .pp claimed");
        Check(e2[1].Error != null && e2[1].Error.Contains("unknown placeholder") && e2[2].Error != null && e2[3].Error == null, "placeholders validated at load");
        var e3 = TranspilerService.Parse(
            "[sum]\nExtensions=.c1\nExecutable=/x/a.exe\nSha256=" + h.ToUpperInvariant() + "  pas2js.exe\nArguments={source}\n"
            + "[sum2]\nExtensions=.c2\nExecutable=/x/a.exe\nSha256=" + h + " *a.exe\nArguments={source}\n"
            + "[sumbad]\nExtensions=.c3\nExecutable=/x/a.exe\nSha256=" + h.Substring(0, 8) + "  a.exe\nArguments={source}\n",
            "/etc/t.ini", new List<string>());
        Check(e3[0].Error == null && e3[0].Sha256 == h && e3[1].Error == null && e3[1].Sha256 == h && e3[2].Error != null && e3[2].Error.Contains("Sha256"), "Sha256 accepts a sha256sum line");


        // override by name, and invalid entries keep refusing their extensions
        string dir2 = Dir + "/ovr"; Directory.CreateDirectory(dir2);
        var svc = Service("");   // empty app ini
        File.WriteAllText(Dir + "/transpilers.ini",
            Section("p", ".o1", Bin, Hash, "") + Section("p", ".o2", Bin, "bad", "")      // invalid replaces valid: takes .o1 too
            + Section("q", ".o3", Bin, "bad", "") + Section("r", ".o3", Bin, Hash, ""));  // invalid first, valid later: refused
        svc.Initialize(Dir);
        Check(svc.HasExtension(".o1") && svc.HasExtension("o2") && svc.HasExtension(".O3") && !svc.HasExtension(".zzz") && !svc.HasExtension(""), "HasExtension");
        Check(!svc.Prepare(Dir + "/hello.o1", null).Success, "invalid replacement refuses .o1");   // (file missing too, but the message below)
        File.WriteAllText(Dir + "/a.o1", ""); File.WriteAllText(Dir + "/a.o3", "");
        Check(svc.Prepare(Dir + "/a.o1", null).ErrorMessage.Contains("not usable") && svc.Prepare(Dir + "/a.o3", null).ErrorMessage.Contains("not usable"), "invalid sections refuse their files");
        Check(svc.ConfigErrors.Contains("Sha256 is required"), "ConfigErrors lists them");

        // a valid section that replaces an invalid one of the same name and drops its extensions says so (no change of behaviour)
        File.WriteAllText(Dir + "/transpilers.ini",
            Section("w", ".w1,.w2", Bin, "bad", "") + Section("w", ".w1", Bin, Hash, "")                  // drops .w2
            + Section("k", ".k1,.k2", Bin, "bad", "") + Section("k", ".k2,.k1,.k3", Bin, Hash, "")        // drops nothing
            + Section("v", ".v1", Bin, Hash, "") + Section("v", ".v2", Bin, Hash, ""));                   // valid replaces valid: no warning
        svc.Initialize(Dir);
        string ce = svc.ConfigErrors;
        Check(ce.Contains("[w] replaces an invalid section") && ce.Contains(".w2") && !ce.Contains(".w1,") && !ce.Contains("[k]") && !ce.Contains("[v]"), "dropped extensions are reported: " + ce);
        Check(svc.HasExtension(".w1") && !svc.HasExtension(".w2") && svc.HasExtension(".k1") && svc.HasExtension(".k3") && svc.HasExtension(".v2") && !svc.HasExtension(".v1"), "dropping extensions changes nothing else");

        // %APPDATA%\WelsonJS\transpilers.ini is read first; a section of the same name in the app folder replaces it
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (appData == Environment.GetEnvironmentVariable("XDG_CONFIG_HOME"))
        {
            Directory.CreateDirectory(appData + "/WelsonJS");
            File.WriteAllText(appData + "/WelsonJS/transpilers.ini", Section("shared", ".sh1", Bin, Hash, "") + Section("p", ".o9", Bin, Hash, ""));
            File.WriteAllText(Dir + "/transpilers.ini", Section("p", ".o8", Bin, Hash, ""));
            svc.Initialize(Dir);
            Check(svc.HasExtension(".sh1") && svc.HasExtension(".o8") && !svc.HasExtension(".o9"), "APPDATA file first, the app folder replaces by name");
            File.Delete(appData + "/WelsonJS/transpilers.ini");
        }
        else Check(false, "run through run-tests.sh (XDG_CONFIG_HOME must be the folder GetFolderPath(ApplicationData) returns)");
    }

    static void IniProfile()
    {
        var doc = IniDocument.Parse("[A]\nonly=1\n[a]\nother=2\nm=\n# hidden\n[B]\nk=3\n[bad\nstray\n", "t.ini");
        Check(doc.Errors.Count == 2 && doc.Get("A", "other") == "2" && doc.Get("A", "only") == "" && doc.Get("A", "m") == "" && doc.Get("B", "k") == "3", "ini keeps every section and reads the last: " + string.Join(" | ", doc.Errors.ToArray()));

        string path = Dir + "/settings.ini";
        File.WriteAllText(path, "; keep me\r\n[Service]\r\nDISABLE_SCREEN_TIME=true\r\n# also\r\n[Service]\r\nDISABLE_SCREEN_TIME=false\r\n");
        var file = new ProfileStringFile(path);
        Check(file.Read("DISABLE_SCREEN_TIME", "Service") == "false" && !file.KeyExists("SCREEN_TIME_MODE", "Service"), "profile reads the last section");
        file.Write("EXTRA", "1", "Service");
        string text = File.ReadAllText(path);
        Check(text.IndexOf("; keep me") >= 0 && text.IndexOf("# also") >= 0 && text.IndexOf("DISABLE_SCREEN_TIME=true") >= 0 && text.IndexOf("EXTRA=1") >= 0, "profile write keeps comments and the earlier section: " + text);
        file.Write("Arguments", "\"{source}\"", "pas2js");
        Check(file.Read("Arguments", "pas2js") == "\"{source}\"", "profile keeps quotes");
        file.DeleteKey("EXTRA", "Service");
        Check(file.Read("EXTRA", "Service") == "" && file.Read("DISABLE_SCREEN_TIME", "Service") == "false", "profile deletes the key on the last section");
        file.DeleteSection("Service");
        text = File.ReadAllText(path);
        Check(file.Read("DISABLE_SCREEN_TIME", "Service") == "" && text.IndexOf("; keep me") >= 0 && text.IndexOf("[Service]") < 0 && text.IndexOf("[pas2js]") >= 0, "profile deletes every section of the name: " + text);
        string lfPath = Dir + "/lf.ini";
        var lfBytes = new UTF8Encoding(false).GetBytes("; c\n[S]\nk=1\n");
        File.WriteAllBytes(lfPath, lfBytes);
        var lf = new ProfileStringFile(lfPath);
        lf.Write("n", "2", "S");
        byte[] written = File.ReadAllBytes(lfPath);
        bool hasCr = false;
        foreach (byte b in written) if (b == 13) hasCr = true;
        Check(!hasCr && lf.Read("k", "S") == "1" && lf.Read("n", "S") == "2", "profile keeps LF line endings");
        try { new ProfileStringFile(path, FileAccess.Read).Write("x", "y", "Service"); Check(false, "profile read-only write"); }
        catch (Exception ex) { Check(ex.Message.IndexOf("No access") >= 0, "profile read-only write is refused"); }
    }

    static void Helpers()
    {
        Check(TranspilerService.Quote("a") == "a" && TranspilerService.Quote("a b") == "\"a b\"" && TranspilerService.Quote("a\"b") == "\"a\\\"b\"" && TranspilerService.Quote("C:\\x y\\") == "\"C:\\x y\\\\\"" && TranspilerService.Quote("") == "\"\"", "Quote");
        string launchFile, launchRest;
        SplitLaunch(TranspilerService.Quote("C:\\x y\\pas2js.exe") + " -Tnodejs " + TranspilerService.Quote("a b"), out launchFile, out launchRest);
        Check(launchFile == "C:\\x y\\pas2js.exe" && launchRest == "-Tnodejs \"a b\"", "SplitLaunch keeps a spaced executable path: " + launchFile + " | " + launchRest);
        var vals = new Dictionary<string, string>(); vals["name"] = "hello";
        Check(TranspilerService.Expand("{NAME}.js", vals) == "hello.js", "Expand");
        string expandError = null;
        try { TranspilerService.Expand("{nope}", vals); } catch (FormatException ex) { expandError = ex.Message; }
        Check(expandError != null && expandError.Contains("unknown placeholder: {nope}"), "Expand names the unknown placeholder: " + expandError);
        try { TranspilerService.Expand("{" + new string('n', 200) + "}", vals); expandError = null; }
        catch (FormatException ex) { expandError = ex.Message; }
        Check(expandError != null && expandError.Contains("{" + new string('n', 64) + "...}") && expandError.IndexOf(new string('n', 65)) < 0, "a long unknown placeholder is shortened: " + expandError);
        var a = TranspilerService.SplitArguments("-Tnodejs  \"-FU{outdir}\" {source} \"a b\" \"\"");
        Check(a.Count == 5 && a[1] == "-FU{outdir}" && a[3] == "a b" && a[4] == "", "SplitArguments");
        TranspilerService.PosixPathsForTests = false;
        Check(TranspilerService.IsLocalPath("C:\\a\\x.pas") && TranspilerService.IsLocalPath("d:/a") && !TranspilerService.IsLocalPath("\\\\s\\x\\a") && !TranspilerService.IsLocalPath("\\\\?\\C:\\a") && !TranspilerService.IsLocalPath("//s/x") && !TranspilerService.IsLocalPath("http://x/a.pas") && !TranspilerService.IsLocalPath("ai:write") && !TranspilerService.IsLocalPath("x.pas"), "IsLocalPath");
        TranspilerService.PosixPathsForTests = true;
        Check(TranspilerService.Shape("", "x") == "x" && TranspilerService.Shape("pas2js", "") == "" && TranspilerService.Shape("pas2js", null) == "", "Shape: empty");
        string program = TranspilerService.Shape("pas2js", "var pas = {};\nrtl.run();\n// end\n");
        Check(program.Contains("exports.main = function(args) { rtl.run(); };\n// end") && program.EndsWith("exports.pas = pas;") && program.IndexOf("rtl.run();") == program.LastIndexOf("rtl.run();"), "Shape: program gets main");
        string unit = TranspilerService.Shape("pas2js", "var pas = {};\n");
        Check(unit.EndsWith("exports.pas = pas;") && !unit.Contains("exports.main"), "Shape: unit has no main");
        Check(program.StartsWith(TranspilerService.IntlPrologue(System.Globalization.CultureInfo.CurrentCulture.Name)) && unit.StartsWith("var Intl = "), "Shape: Intl prologue");
        string prologue = TranspilerService.IntlPrologue("ko-KR");
        Check(prologue.EndsWith(";\n") && prologue.IndexOf('\n') == prologue.Length - 1 && prologue.Contains("locale: \"ko-KR\"") && TranspilerService.IntlPrologue("").Contains("locale: \"en-US\"") && TranspilerService.IntlPrologue("a\"b").Contains("locale: \"en-US\""), "IntlPrologue: one line, locale checked");
    }

    static void PrepareAndCollect()
    {
        File.WriteAllText(Dir + "/transpilers.ini",
            Section("pas2js", ".pas", Bin, Hash.ToUpperInvariant(), "Module=pas2js\nTimeout=30")
            + Section("bad", ".bad", Bin, new string('0', 64), "")
            + Section("lnk", ".lnk", Dir + "/links/p2j.exe", Hash, "")
            + Section("esc", ".esc", Bin, Hash, "Output=../escape.js")
            + Section("inv", ".inv", Bin, "xyz", ""));
        var svc = new TranspilerService();
        Check(svc.Initialize(Dir) == 5 && svc.HasExtension(".pas"), "Initialize reads the folder of app.js");

        // plan
        TranspilePlan plan = svc.Prepare("hello.pas", null);   // relative: resolved against the application directory
        Check(plan.Success && plan.Token.Length == 32 && plan.ErrorMessage == "", "Prepare: " + plan.ErrorMessage);
        Check(plan.CommandLine.StartsWith(Bin + " -Tnodejs ") && plan.CommandLine.EndsWith(" " + Dir + "/hello.pas") && plan.WorkingDirectory == Dir && plan.TimeoutMilliseconds == 30000 && plan.PollMilliseconds == 50, "plan fields: " + plan.CommandLine);
        Check(svc.OpenPlans == 1 && Locked(Bin), "executable held while the plan is open");
        Check(plan.IsTimedOut(30000.0) && plan.IsTimedOut(30001) && !plan.IsTimedOut(29999) && !plan.IsTimedOut(null) && !plan.IsTimedOut("x"), "IsTimedOut");
        var running = new FakeExec(); running.Status = 0;
        Check(plan.IsRunning(running) && !plan.IsRunning(new FakeExec()) && !plan.IsRunning(null) && plan.IsRunning("x"), "IsRunning (null: no; Status unreadable: still running)");

        // collect: a real pas2js run
        FakeExec exec = Run(plan);
        string collectedOut = PlanOutDir(plan);
        Check(collectedOut.Length > 0 && Directory.Exists(collectedOut), "plan output folder exists before collect: " + collectedOut);
        TranspileResult r = svc.CollectExec(plan.Token, exec, false, "");
        Check(r.Success && r.JavaScript.Contains("Hello from TranspilerService") && r.JavaScript.Contains("exports.main = function(args) { rtl.run(); };") && r.JavaScript.EndsWith("exports.pas = pas;"), "collect: shaped module: " + r.ErrorMessage);
        Check(svc.OpenPlans == 0 && !Locked(Bin) && !Directory.Exists(collectedOut), "collect releases the executable and the folder: " + collectedOut);
        File.WriteAllText(Dir + "/hello.js.out", r.JavaScript);   // for the Node harness
        r = svc.CollectExec(plan.Token, exec, false, "");
        Check(!r.Success && r.ErrorMessage.Contains("Unknown"), "token is accepted once");

        // failures
        plan = svc.Prepare(Dir + "/broken.pas", null);
        exec = Run(plan);
        r = svc.CollectExec(plan.Token, exec, false, "");
        Check(!r.Success && r.ErrorMessage.Contains("failed (exit code 6)") && r.Diagnostics.Contains("undefinedthing") && r.JavaScript == "", "compile error: " + r.ErrorMessage);
        TranspilePlan p;
        p = svc.Prepare(Dir + "/hello.pas", null); r = svc.CollectExec(p.Token, null, false, "");
        Check(!r.Success && r.ErrorMessage == "pas2js: could not be started", "no exec: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/hello.pas", null); r = svc.CollectExec(p.Token, null, false, "The system cannot find the file specified.");
        Check(r.ErrorMessage == "pas2js: could not be started: The system cannot find the file specified.", "start error: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/hello.pas", null); r = svc.CollectExec(p.Token, null, false, "false");
        Check(!r.Success && r.ErrorMessage == "pas2js: could not be started", "startError false means no start error: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/hello.pas", null); r = svc.CollectExec(p.Token, running, true, "");
        Check(!r.Success && r.ErrorMessage.Contains("still running") && r.ErrorMessage.Contains("not collected") && svc.OpenPlans == 1 && Locked(Bin), "CollectExec refuses a running process and keeps the plan: " + r.ErrorMessage);
        Check(svc.Dispose(p.Token) && svc.OpenPlans == 0, "Dispose after a refused collect");
        p = svc.Prepare(Dir + "/hello.pas", null); var stopped = new FakeExec(); stopped.Status = 1; stopped.ExitCode = -1; stopped.StdErr = new FakeStream("stopped after this");
        r = svc.CollectExec(p.Token, stopped, true, "");
        Check(r.ErrorMessage == "pas2js: did not finish within 30 s and was stopped" && r.Diagnostics.Contains("stopped after this"), "timeout after the process has stopped keeps its output: " + r.ErrorMessage + " " + r.Diagnostics);
        p = svc.Prepare(Dir + "/hello.pas", null); var st = new FakeExec(); st.Status = 2; st.StdErr = new FakeStream("boom");
        r = svc.CollectExec(p.Token, st, false, "");
        Check(r.ErrorMessage.Contains("WshScriptExec status 2") && r.Diagnostics.Contains("boom"), "bad status: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/hello.pas", null); r = svc.CollectExec(p.Token, "not an exec", false, "");
        Check(!r.Success && r.ErrorMessage.Contains("could not be read"), "unreadable exec: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/hello.pas", null); var big = new FakeExec(); big.ExitCode = 1; big.StdOut = new FakeStream(new string('Q', 100000)); big.StdErr = new FakeStream(new string('Z', 70000));
        r = svc.CollectExec(p.Token, big, false, "");
        Check(r.Diagnostics.Split('Q').Length - 1 == 65536 && r.Diagnostics.Split('Z').Length - 1 == 65536 && r.Diagnostics.Contains("stdout truncated") && r.Diagnostics.Contains("stderr truncated"), "streams are capped");
        p = svc.Prepare(Dir + "/hello.pas", null); r = svc.CollectExec(p.Token, new FakeExec(), false, "");
        Check(!r.Success && r.ErrorMessage.Contains("wrote no output"), "missing output: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/hello.pas", null); File.Copy(Dir + "/hello.pas", PlanOutDir(p) + "/hello.js", true);
        r = svc.CollectExec(p.Token, new FakeExec(), false, "");
        Check(r.Success && r.JavaScript.EndsWith("exports.pas = pas;"), "any output text is shaped");

        // output confinement: a link to a file outside the folder, and an Output outside {outdir}
        p = svc.Prepare(Dir + "/hello.pas", null); string od = PlanOutDir(p);
        Process.Start("ln", "-s " + TranspilerService.Quote(Dir + "/hello.pas") + " " + TranspilerService.Quote(od + "/hello.js")).WaitForExit();
        r = svc.CollectExec(p.Token, new FakeExec(), false, "");
        Check(!r.Success && r.JavaScript == "" && r.ErrorMessage.Contains("cannot read the output") && !Directory.Exists(od), "output symlink refused: " + r.ErrorMessage);
        p = svc.Prepare(Dir + "/x.esc", null);
        Check(!p.Success && p.ErrorMessage.Contains("Output must be inside {outdir}") && svc.OpenPlans == 0, "Output outside {outdir} refused: " + p.ErrorMessage);

        // Prepare refusals
        string[] refused = { "", "ai:write a program", "http://x/a.pas", "//srv/s/a.pas", Dir + "/missing.pas", Dir + "/x.mod", Dir + "/x.bad", Dir + "/x.lnk", Dir + "/x.inv", Dir + "/per%cent.pas" };
        string[] why = { "local", "local", "local", "local", "does not exist", "No transpiler", "SHA-256 verification failed", "reparse", "not usable", "'%'" };
        int foldersBefore = CountFolders();
        for (int i = 0; i < refused.Length; i++)
        {
            p = svc.Prepare(refused[i], null);
            Check(!p.Success && p.Token == "" && p.ErrorMessage.Contains(why[i]) && svc.OpenPlans == 0, "Prepare refuses [" + refused[i] + "]: " + p.ErrorMessage);
        }
        Check(!Locked(Bin) && CountFolders() == foldersBefore, "refused plans leave nothing behind");

        // limits and Dispose
        var open = new List<string>();
        for (int i = 0; i < 8; i++) open.Add(svc.Prepare(Dir + "/hello.pas", null).Token);
        p = svc.Prepare(Dir + "/hello.pas", null);
        Check(!p.Success && p.ErrorMessage.Contains("Too many open") && svc.OpenPlans == 8, "at most 8 open plans");
        foreach (string t in open) Check(svc.Dispose(t), "Dispose");
        Check(!svc.Dispose(open[0]) && !svc.Dispose(null) && !svc.Dispose("nope") && svc.OpenPlans == 0 && !Locked(Bin), "Dispose: used or unknown tokens refused");
        Check(!svc.CollectExec("0000", null, false, "").Success && !svc.CollectExec(null, null, false, "").Success, "made-up tokens refused");
    }

    static int CountFolders()
    {
        string root = Path.Combine(Path.GetTempPath(), "welsonjs-transpile");
        return Directory.Exists(root) ? Directory.GetDirectories(root).Length : 0;
    }

    static void Callbacks()
    {
        File.WriteAllText(Dir + "/transpilers.ini", Section("pas2js", ".pas", Bin, Hash, "Module=pas2js"));
        var m = new ManagedObject();
        var svc = new TranspilerService();
        var events = new List<string>();
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { events.Add(source + "|" + level + "|" + message); }, null);
        svc.Initialize(Dir);
        TranspilePlan p = svc.Prepare(Dir + "/hello.pas", null);
        svc.CollectExec(p.Token, Run(p), false, "");
        Check(events.Contains("transpiler|info|config loaded") && events.Contains("transpiler|info|plan created") && events.Contains("transpiler|info|collect"), "transpiler events through the global callback: " + string.Join(",", events.ToArray()));
        Check(m.FormatDebugEvent("transpiler", "warn", "x", "y") == "[transpiler:warn] x: y" && m.FormatDebugEvent("a", "info", "x", null) == "[a:info] x", "FormatDebugEvent");

        // other components emit through the same channel, whichever ManagedObject instance registered it
        events.Clear();
        try { new ManagedObject().CreateObject("No.Such.ProgId.Anywhere", null); } catch (Exception) { }
        try { new ManagedObject().CreateObject("", null); } catch (ArgumentException) { }
        try { new ManagedObject().Wrap(new object()); } catch (ArgumentException) { }
        Check(new MsCompress().CompressFile(Dir + "/missing.txt", Dir + "/x.out") == false, "CompressFile still returns false");
        Check(new ProcessControl().Open(Dir + "/no-such-program.exe") == -1, "Open still returns -1");
        Check(events.Contains("managedobject|error|CreateObject failed") && events.Contains("managedobject|error|CreateObject without a ProgID") && events.Contains("managedobject|warn|Wrap refused a managed object"), "ManagedObject failures: " + string.Join(",", events.ToArray()));
        Check(events.Contains("compress|warn|CompressFile failed") && events.Contains("process|warn|Open failed"), "MsCompress/ProcessControl failures: " + string.Join(",", events.ToArray()));
        string pfile = Dir + "/profile.ini";
        File.WriteAllText(pfile, "");
        events.Clear();
        m.EmitDebug("script", "info", "hello", 5);
        m.EmitDebug("script", "info", "no data", null);
        Check(events.Count == 2 && events[0] == "script|info|hello", "EmitDebug from a script");

        // level filter
        events.Clear();
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { events.Add(level); }, "warn");
        m.EmitDebug("s", "debug", "a", null); m.EmitDebug("s", "info", "b", null); m.EmitDebug("s", "warn", "c", null); m.EmitDebug("s", "error", "d", null);
        Check(string.Join(",", events.ToArray()) == "warn,error", "level filter: " + string.Join(",", events.ToArray()));
        events.Clear();
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { events.Add(level); }, "nonsense");
        m.EmitDebug("s", "debug", "a", null);
        Check(events.Count == 1, "unknown level delivers everything");

        // a throwing callback changes nothing
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { throw new InvalidOperationException("boom"); }, null);
        p = svc.Prepare(Dir + "/hello.pas", null);
        Check(p.Success && m.LastDebugError.Contains("InvalidOperationException: boom"), "a throwing callback changes nothing: " + m.LastDebugError);
        svc.Dispose(p.Token);
        try { new ManagedObject().CreateObject("No.Such.ProgId.Anywhere", null); Check(false, "CreateObject still throws"); }
        catch (System.Runtime.InteropServices.COMException) { Check(true, "CreateObject still throws the same COMException"); }
        catch (Exception ex) { Check(false, "CreateObject still throws a COMException, got " + ex.GetType().Name); }

        // never nested, also across components
        int depth = 0, max = 0, created = 0;
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data)
        {
            depth++; max = Math.Max(max, depth);
            if (message == "plan created") { created++; svc.Dispose(svc.Prepare(Dir + "/hello.pas", null).Token); m.EmitDebug("x", "error", "inside", null); }
            depth--;
        }, null);
        p = svc.Prepare(Dir + "/hello.pas", null);
        Check(p.Success && max == 1 && created == 1 && svc.OpenPlans == 1, "never nested: depth " + max + ", created " + created);
        svc.Dispose(p.Token);

        // only on the registering thread; others are dropped and counted
        int other = 0;
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { other++; }, null);
        var t = new Thread(delegate() { svc.Dispose(svc.Prepare(Dir + "/hello.pas", null).Token); new ManagedObject().EmitDebug("t", "info", "x", null); });
        t.Start(); t.Join();
        Check(other == 0 && m.DroppedDebugEvents >= 2, "not called from another thread, dropped " + m.DroppedDebugEvents);
        m.EmitDebug("t", "info", "x", null);
        Check(other == 1, "still called on the registering thread");

        // another thread registering takes the callback over
        int mine = 0, theirs = 0;
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { mine++; }, null);
        t = new Thread(delegate() { new ManagedObject().SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { theirs++; }, null); m.EmitDebug("t", "info", "x", null); });
        t.Start(); t.Join();
        m.EmitDebug("t", "info", "x", null);
        Check(mine == 0 && theirs == 1, "the last registration wins: " + mine + "/" + theirs);

        m.SetDebugCallback(null, null);
        m.EmitDebug("t", "info", "x", null);
        svc.Dispose(svc.Prepare(Dir + "/hello.pas", null).Token);
        Check(theirs == 1 && mine == 0, "SetDebugCallback(null) removes it");
        m.SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { other += 100; }, null);
        m.SetDebugCallback(Type.Missing, Type.Missing);
        m.EmitDebug("t", "info", "x", null);
        Check(other == 1, "an omitted callback removes it");
        Environment.SetEnvironmentVariable("WELSONJS_MANAGED_DEBUG", "TRUE");
        Check(m.DebugRequested, "DebugRequested");
        Environment.SetEnvironmentVariable("WELSONJS_MANAGED_DEBUG", "0");
        Check(!m.DebugRequested, "DebugRequested off");
    }

    // review fixes: the compiler gets the verified text, the log has no arguments, a success never reads the streams
    static void Review()
    {
        File.WriteAllText(Dir + "/transpilers.ini", Section("pas2js", ".pas", Bin, Hash, "Module=pas2js"));
        var svc = new TranspilerService();
        svc.Initialize(Dir);
        string good = File.ReadAllText(Dir + "/hello.pas");

        // the file on disk is another program than the text that was verified: the text is compiled
        TranspilePlan p = svc.Prepare(Dir + "/broken.pas", good);
        string copy = p.CommandLine.Substring(p.CommandLine.LastIndexOf(' ') + 1);
        Check(p.Success && copy != Dir + "/broken.pas" && copy.EndsWith("/broken.pas") && File.ReadAllText(copy) == good, "Prepare compiles a copy of the given text: " + p.CommandLine);
        Check(File.ReadAllBytes(copy).Length == new UTF8Encoding(false).GetByteCount(good), "the copy is the text as UTF-8 without a BOM");
        var ok = Run(p); ok.StdOut = new FakeStream("fine"); var okOut = ok.StdOut; ok.StdErr = new FakeStream("warning");
        TranspileResult r = svc.CollectExec(p.Token, ok, false, "");
        Check(r.Success && r.JavaScript.Contains("Hello from TranspilerService") && r.Diagnostics == "", "the verified text was compiled, not the file: " + r.ErrorMessage);
        Check(okOut.Touched == 0 && ok.StdErr.Touched == 0, "a success reads no stream (a child holding the pipes cannot hang it)");
        Check(!File.Exists(copy), "the copy is deleted with the folder");

        // the file on disk is swapped after Prepare: still the verified text
        File.WriteAllText(Dir + "/swap.pas", good);
        p = svc.Prepare(Dir + "/swap.pas", good);
        File.WriteAllText(Dir + "/swap.pas", "program evil; begin WriteLn('evil'); end.");
        r = svc.CollectExec(p.Token, Run(p), false, "");
        Check(r.Success && r.JavaScript.Contains("Hello from TranspilerService") && !r.JavaScript.Contains("evil"), "a changed file is not compiled: " + r.ErrorMessage);

        // null compiles the file in place
        p = svc.Prepare(Dir + "/hello.pas", null);
        Check(p.CommandLine.EndsWith(" " + Dir + "/hello.pas"), "null text: the file itself");
        svc.Dispose(p.Token);

        // a failure reads the streams
        p = svc.Prepare(Dir + "/broken.pas", null);
        var bad = Run(p);
        var badOut = bad.StdOut; var badErr = bad.StdErr;
        r = svc.CollectExec(p.Token, bad, false, "");
        Check(!r.Success && r.Diagnostics.Length > 0 && (badOut.Touched > 0 || badErr.Touched > 0), "a failure reads the streams: " + r.ErrorMessage);

        // the debug log has the executable but never the arguments
        var events = new List<string>();
        new ManagedObject().SetDebugCallback((Cb)delegate(string source, string level, string message, string data) { events.Add(message + "|" + data); }, null);
        p = svc.Prepare(Dir + "/hello.pas", good);
        svc.Dispose(p.Token);
        string created = events.Find(delegate(string e) { return e.StartsWith("plan created|"); });
        Check(created != null && created.Contains(Bin) && !created.Contains("-Tnodejs") && !created.Contains("-FU") && !created.Contains("hello.pas") && !created.Contains(p.Token), "plan created logs no arguments: " + created);

        // a '%' in the command line is refused without printing it
        p = svc.Prepare(Dir + "/per%cent.pas", null);
        Check(!p.Success && p.ErrorMessage.Contains("'%'") && !p.ErrorMessage.Contains("-Tnodejs") && !p.ErrorMessage.Contains(Bin), "% refusal does not echo the command line: " + p.ErrorMessage);

        // a hanging stream is bounded and does not hold the service lock
        int previousTimeout = TranspilerService.StreamReadMilliseconds;
        int previousReaders = TranspilerService.MaxStreamReaders;
        try
        {
            TranspilerService.MaxStreamReaders = 0;
            p = svc.Prepare(Dir + "/hello.pas", null);
            var capped = new FakeExec(); capped.ExitCode = 1; capped.StdErr = new FakeStream("hidden");
            r = svc.CollectExec(p.Token, capped, false, "");
            Check(!r.Success && r.Diagnostics.Contains("too many stream reads") && r.Diagnostics.IndexOf("hidden") < 0, "a full reader cap starts no more reads: " + r.Diagnostics);
            TranspilerService.MaxStreamReaders = previousReaders;

            TranspilerService.StreamReadMilliseconds = 300;
            p = svc.Prepare(Dir + "/hello.pas", null);
            int lockMs = -1, seen = -1;
            Thread observer = new Thread((ThreadStart)delegate
            {
                Thread.Sleep(50);
                var sw2 = Stopwatch.StartNew();
                seen = svc.OpenPlans;
                bool has = svc.HasExtension(".pas");
                lockMs = (int)sw2.ElapsedMilliseconds;
                if (!has) lockMs = 9999;
            });
            observer.Start();
            var sw = Stopwatch.StartNew();
            r = svc.CollectExec(p.Token, new HangExec(), false, "");
            observer.Join();
            Check(!r.Success && r.Diagnostics.IndexOf("timed out after") >= 0 && sw.ElapsedMilliseconds >= 250 && sw.ElapsedMilliseconds < 2000, "hanging streams time out: " + sw.ElapsedMilliseconds + " ms " + r.Diagnostics);
            Check(seen == 0 && lockMs >= 0 && lockMs < 100, "CollectExec does not hold the lock while reading streams: " + lockMs + " ms, open=" + seen);
            Check(svc.OpenPlans == 0, "a timed-out stream read still releases the plan");

            p = svc.Prepare(Dir + "/hello.pas", null);
            var wedgeWatch = Stopwatch.StartNew();
            r = svc.CollectExec(p.Token, new StdoutHangExec(), false, "");
            Check(!r.Success && r.Diagnostics.Contains("compiler said this") && r.Diagnostics.Contains("stdout not read: timed out") && r.Diagnostics.IndexOf("stderr not read") < 0 && wedgeWatch.ElapsedMilliseconds < 2000 && svc.OpenPlans == 0, "a blocked stdout does not drop stderr: " + wedgeWatch.ElapsedMilliseconds + " ms " + r.Diagnostics);
        }
        finally { TranspilerService.StreamReadMilliseconds = previousTimeout; TranspilerService.MaxStreamReaders = previousReaders; }

        new ManagedObject().SetDebugCallback(null, null);
    }
}
