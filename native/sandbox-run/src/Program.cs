// sandbox-run.exe: the only program Sims Helper starts for the 3D Creator (v0.6.0-3d-creator.md, section 2.3).
// Written for the C# 5 compiler that ships with .NET Framework 4.8 (csc.exe): no string interpolation, no ?., no
// out var. Every mode prints exactly one JSON line on stdout, then exits 0; any other exit code means the launcher
// itself broke, and the app treats that as a failed start.
//
// Modes:
//   sandbox-run.exe --version
//   sandbox-run.exe probe-vram
//   sandbox-run.exe run --job <id> --tool-dir <dir> --exe <file under tool-dir> --work-root <dir>
//                       [--input-dir <dir>] [--memory-mb <n>] [--time-sec <n>] [--profile appcontainer|restricted]
//                       [--env KEY=VALUE]... -- <args>...
//   sandbox-run.exe cleanup --job <id> --work-root <dir>
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace SandboxRun
{
    /// <summary>One sandboxed start, as the app asked for it. Sandbox.Check decides whether it may run.</summary>
    public sealed class SandboxSpec
    {
        public string JobId;
        public string ToolDir;      // read + execute for the sandbox
        public string ExePath;      // must sit inside ToolDir
        public string InputDir;     // read only for the sandbox; may be null
        public string WorkRoot;     // <localAppData>\SimsHelperWork
        public string WorkDir;      // WorkRoot\JobId, made fresh by the launcher: the only place the sandbox writes
        public string LogPath;      // WorkDir\log.txt: the child's stdout and stderr go here, never to the launcher's stdout
        public long MemoryBytes;
        public int TimeSeconds;
        public string Profile = "appcontainer"; // "appcontainer" (Blender, K2) or "restricted" (GPU tools: restricted token + job, section 2.4)
        public List<string> Args = new List<string>();
        public SortedDictionary<string, string> Env = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>What happened to one start. Status: exited, timeout, memory, refused, failed.</summary>
    public sealed class SandboxResult
    {
        public string Status;
        public int ExitCode;
        public string Detail;
        public string Boundary; // which boundary held the process: appcontainer+job, or none (the unsandboxed stub)

        public static SandboxResult Refused(string detail)
        {
            SandboxResult r = new SandboxResult();
            r.Status = "refused";
            r.Detail = detail;
            r.Boundary = "none";
            return r;
        }

        public static SandboxResult Failed(string detail)
        {
            SandboxResult r = new SandboxResult();
            r.Status = "failed";
            r.Detail = detail;
            r.Boundary = "none";
            return r;
        }
    }

    public static class Program
    {
        public const string Version = "0.6.0-k2";
        public const long DefaultMemoryBytes = 8L * 1024 * 1024 * 1024;
        public const int DefaultTimeSeconds = 600;
        private static readonly Regex JobIdShape = new Regex("^[A-Za-z0-9][A-Za-z0-9-]{0,63}\\z");

        public static int Main(string[] argv)
        {
            try
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                if (argv.Length == 1 && argv[0] == "--version")
                {
                    Console.WriteLine(new Json().Str("status", "ok").Str("version", Version).ToString());
                    return 0;
                }
                if (argv.Length == 1 && argv[0] == "probe-vram")
                {
                    Console.WriteLine(Vram.Probe());
                    return 0;
                }
                if (argv.Length >= 1 && argv[0] == "run")
                {
                    SandboxSpec spec;
                    string problem = ParseRun(argv, out spec);
                    SandboxResult result = problem != null ? SandboxResult.Refused(problem) : RunChecked(spec);
                    Console.WriteLine(ResultJson(result));
                    return 0;
                }
                if (argv.Length >= 1 && argv[0] == "cleanup")
                {
                    Console.WriteLine(Cleanup(argv));
                    return 0;
                }
                Console.WriteLine(new Json().Str("status", "refused").Str("detail", "unknown mode").ToString());
                return 0;
            }
            catch (Exception e)
            {
                Console.WriteLine(new Json().Str("status", "failed").Str("detail", e.GetType().Name + ": " + e.Message).ToString());
                return 2;
            }
        }

        private static SandboxResult RunChecked(SandboxSpec spec)
        {
            string refusal = Sandbox.Check(spec);
            if (refusal != null) return SandboxResult.Refused(refusal);
            if (Directory.Exists(spec.WorkDir) || File.Exists(spec.WorkDir)) return SandboxResult.Refused("work folder already exists");
            Directory.CreateDirectory(spec.WorkDir);
            return Sandbox.Run(spec);
        }

        public static string ResultJson(SandboxResult r)
        {
            Json j = new Json().Str("status", r.Status).Str("boundary", r.Boundary ?? "none");
            if (r.Status == "exited") j.Num("exitCode", r.ExitCode);
            if (r.Detail != null) j.Str("detail", r.Detail);
            return j.ToString();
        }

        /// <summary>Reads the run arguments. Returns why they are unusable, or null.</summary>
        public static string ParseRun(string[] argv, out SandboxSpec spec)
        {
            spec = new SandboxSpec();
            spec.MemoryBytes = DefaultMemoryBytes;
            spec.TimeSeconds = DefaultTimeSeconds;
            int i = 1;
            for (; i < argv.Length; i++)
            {
                string a = argv[i];
                if (a == "--") { i++; break; }
                if (i + 1 >= argv.Length) return "missing value for " + a;
                string v = argv[++i];
                switch (a)
                {
                    case "--job": spec.JobId = v; break;
                    case "--tool-dir": spec.ToolDir = v; break;
                    case "--exe": spec.ExePath = v; break;
                    case "--input-dir": spec.InputDir = v; break;
                    case "--work-root": spec.WorkRoot = v; break;
                    case "--memory-mb":
                        long mb;
                        if (!long.TryParse(v, out mb) || mb < 64 || mb > 65536) return "bad --memory-mb";
                        spec.MemoryBytes = mb * 1024 * 1024;
                        break;
                    case "--time-sec":
                        int sec;
                        if (!int.TryParse(v, out sec) || sec < 1 || sec > 7200) return "bad --time-sec";
                        spec.TimeSeconds = sec;
                        break;
                    case "--profile":
                        if (v != "appcontainer" && v != "restricted") return "bad --profile";
                        spec.Profile = v;
                        break;
                    case "--env":
                        int eq = v.IndexOf('=');
                        if (eq <= 0) return "bad --env";
                        spec.Env[v.Substring(0, eq)] = v.Substring(eq + 1);
                        break;
                    default: return "unknown option " + a;
                }
            }
            for (; i < argv.Length; i++) spec.Args.Add(argv[i]);
            if (spec.JobId == null || !JobIdShape.IsMatch(spec.JobId)) return "bad --job";
            if (spec.ToolDir == null || spec.ExePath == null || spec.WorkRoot == null) return "missing --tool-dir, --exe or --work-root";
            spec.WorkDir = Path.Combine(spec.WorkRoot, spec.JobId);
            spec.LogPath = Path.Combine(spec.WorkDir, "log.txt");
            return null;
        }

        private static string Cleanup(string[] argv)
        {
            if (argv.Length != 5) return new Json().Str("status", "refused").Str("detail", "bad cleanup arguments").ToString();
            string job = null, root = null;
            for (int i = 1; i + 1 < argv.Length; i += 2)
            {
                if (argv[i] == "--job" && job == null) job = argv[i + 1];
                else if (argv[i] == "--work-root" && root == null) root = argv[i + 1];
                else return new Json().Str("status", "refused").Str("detail", "bad cleanup arguments").ToString();
            }
            if (job == null || !JobIdShape.IsMatch(job) || root == null)
                return new Json().Str("status", "refused").Str("detail", "bad cleanup arguments").ToString();
            // Whether this folder may be deleted at all is the security block's verdict (Security.cs).
            string refusal = Sandbox.CheckCleanup(root, job);
            if (refusal != null) return new Json().Str("status", "refused").Str("detail", refusal).ToString();
            string dir = Path.Combine(root, job);
            if (!Directory.Exists(dir)) return new Json().Str("status", "ok").Str("detail", "nothing there").ToString();
            DeleteTree(dir);
            return new Json().Str("status", "ok").ToString();
        }

        /// <summary>
        /// Deletes a folder without following links inside it: a link (to a folder or a file) is removed itself,
        /// never what it points at, and read-only marks the tool left are cleared only on plain entries.
        /// </summary>
        private static void DeleteTree(string dir)
        {
            foreach (string sub in Directory.GetDirectories(dir))
            {
                FileAttributes a = File.GetAttributes(sub);
                if ((a & FileAttributes.ReparsePoint) != 0)
                {
                    Directory.Delete(sub, false);
                    continue;
                }
                if ((a & FileAttributes.ReadOnly) != 0) File.SetAttributes(sub, a & ~FileAttributes.ReadOnly);
                DeleteTree(sub);
            }
            foreach (string f in Directory.GetFiles(dir))
            {
                FileAttributes a = File.GetAttributes(f);
                if ((a & FileAttributes.ReparsePoint) == 0 && (a & FileAttributes.ReadOnly) != 0) File.SetAttributes(f, FileAttributes.Normal);
                File.Delete(f);
            }
            Directory.Delete(dir, false);
        }
    }

    /// <summary>Joins arguments into one Windows command line that CommandLineToArgvW splits back the same way.</summary>
    public static class ArgQuote
    {
        public static string Join(string exe, IList<string> args)
        {
            StringBuilder sb = new StringBuilder();
            Append(sb, exe);
            foreach (string a in args)
            {
                sb.Append(' ');
                Append(sb, a);
            }
            return sb.ToString();
        }

        /// <summary>The arguments alone, without the program name (for ProcessStartInfo.Arguments).</summary>
        public static string JoinArgs(IList<string> args)
        {
            StringBuilder sb = new StringBuilder();
            foreach (string a in args)
            {
                if (sb.Length > 0) sb.Append(' ');
                Append(sb, a);
            }
            return sb.ToString();
        }

        private static void Append(StringBuilder sb, string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0)
            {
                sb.Append(arg);
                return;
            }
            sb.Append('"');
            int backslashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\') { backslashes++; continue; }
                if (c == '"') sb.Append('\\', backslashes * 2 + 1);
                else sb.Append('\\', backslashes);
                backslashes = 0;
                sb.Append(c);
            }
            sb.Append('\\', backslashes * 2);
            sb.Append('"');
        }
    }

    /// <summary>A flat JSON object writer: strings, numbers, booleans and pre-written JSON values.</summary>
    public sealed class Json
    {
        private readonly StringBuilder sb = new StringBuilder("{");

        private Json Key(string k)
        {
            if (sb.Length > 1) sb.Append(',');
            sb.Append(Quote(k)).Append(':');
            return this;
        }

        public Json Str(string k, string v) { Key(k).sb.Append(v == null ? "null" : Quote(v)); return this; }
        public Json Num(string k, long v) { Key(k).sb.Append(v.ToString(System.Globalization.CultureInfo.InvariantCulture)); return this; }
        public Json Bool(string k, bool v) { Key(k).sb.Append(v ? "true" : "false"); return this; }
        public Json Raw(string k, string json) { Key(k).sb.Append(json); return this; }
        public override string ToString() { return sb.ToString() + "}"; }

        public static string Quote(string s)
        {
            StringBuilder q = new StringBuilder("\"");
            foreach (char c in s)
            {
                if (c == '"') q.Append("\\\"");
                else if (c == '\\') q.Append("\\\\");
                else if (c < 0x20 || c > 0x7e) q.Append("\\u").Append(((int)c).ToString("x4"));
                else q.Append(c);
            }
            return q.Append('"').ToString();
        }
    }
}
