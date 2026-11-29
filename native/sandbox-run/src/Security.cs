// SECURITY BLOCK (Fable only, v0.6.0-3d-creator.md section 2.5). This is the unsandboxed stub that K2 must turn red:
// it starts the child with no AppContainer and no Job Object, so all three negative tests fail until Fable replaces it.
//
// Contract the real block keeps (Program.cs relies on it):
// - Check(spec) returns why the spec may not start, or null. Program.cs has already parsed it and checked the job id.
// - Run(spec) is called only after Check passed and Program.cs made spec.WorkDir fresh. It sends the child's stdout
//   and stderr to spec.LogPath, writes nothing to the launcher's own stdout, waits at most spec.TimeSeconds, and
//   returns status "exited" (with ExitCode), "timeout", "memory" or "failed" (with Detail), and Boundary.
using System;
using System.Diagnostics;
using System.IO;

namespace SandboxRun
{
    public static class Sandbox
    {
        public static string Check(SandboxSpec spec)
        {
            if (!File.Exists(spec.ExePath)) return "exe not found";
            return null;
        }

        public static SandboxResult Run(SandboxSpec spec)
        {
            ProcessStartInfo psi = new ProcessStartInfo(spec.ExePath, ArgQuote.JoinArgs(spec.Args));
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.WorkingDirectory = spec.WorkDir;
            foreach (var kv in spec.Env) psi.EnvironmentVariables[kv.Key] = kv.Value;
            using (StreamWriter log = new StreamWriter(spec.LogPath))
            using (Process p = new Process())
            {
                object gate = new object();
                p.StartInfo = psi;
                p.OutputDataReceived += (s, e) => { if (e.Data != null) lock (gate) log.WriteLine(e.Data); };
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (gate) log.WriteLine(e.Data); };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                SandboxResult r = new SandboxResult();
                r.Boundary = "none";
                if (!p.WaitForExit(spec.TimeSeconds * 1000))
                {
                    p.Kill();
                    r.Status = "timeout";
                    return r;
                }
                p.WaitForExit();
                r.Status = "exited";
                r.ExitCode = p.ExitCode;
                return r;
            }
        }
    }
}
