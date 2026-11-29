// SECURITY BLOCK (Fable only, v0.6.0-3d-creator.md section 2.5). Layer 3 of section 2.3: the OS boundary.
//
// Contract (Program.cs relies on it):
// - Check(spec) returns why the spec may not start, or null. It never throws and it changes nothing on disk.
// - Run(spec) is called only after Check passed and Program.cs made spec.WorkDir fresh. It checks again, sends the
//   child's stdout and stderr to spec.LogPath, writes nothing to the launcher's own stdout, waits at most
//   spec.TimeSeconds, and returns status "exited" (with ExitCode), "timeout", "memory" or "failed" (with Detail).
//   Boundary is "appcontainer+job" only when a child was started inside both and that was verified before it ran.
//
// What holds the child (profile "appcontainer"):
// 1. AppContainer token with zero capabilities: no network (loopback included), and no file the container's SID
//    was not granted. The grants are read+execute on ToolDir, read on InputDir, modify on WorkDir. Nothing else.
// 2. Job Object: one process, memory limit, kill on close, no breakaway, UI restrictions. The launcher is not in it.
// 3. Child-process policy on the process itself (a second "no child process" layer under the job limit).
// 4. Only two handles are inherited (NUL for stdin, the log for stdout and stderr), and the environment is built
//    here, never copied from the launcher.
//
// Fail closed: every step that cannot be completed or verified ends the start. Do not loosen a step to make a tool
// run (locked decision 2). Profile "restricted" is refused until it has a design (see Check).
#pragma warning disable 0649, 0169, 0414
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;

namespace SandboxRun
{
    public static class Sandbox
    {
        public const string BoundaryAppContainer = "appcontainer+job";
        private const string ContainerName = "SimsHelper.Sandbox3D";
        private const string ContainerDisplayName = "Sims Helper 3D sandbox";
        private const string ContainerDescription = "Runs the Sims Helper 3D tools with no network and no access to personal files.";
        private const string PrivateFolder = "_sandbox"; // inside WorkDir: TEMP, the stand-in profile and Blender's user folders

        private const long MinMemoryBytes = 64L * 1024 * 1024;
        private const long MaxMemoryBytes = 65536L * 1024 * 1024;
        private const int MaxTimeSeconds = 7200;
        private const int MaxCommandLineChars = 32000;
        private const int MaxEnvEntries = 32;

        // DETACHED_PROCESS, not CREATE_NO_WINDOW: the child gets no console at all, so Windows never starts a console
        // host for it. A console host would be a second process tied to a child whose job allows exactly one.
        // The boundary is the same with either flag. See the result note before changing this.
        private const uint ConsoleFlag = Native.DETACHED_PROCESS;

        // The work root's own name. Run and cleanup both refuse a root with any other name, so the one folder this
        // program ever deletes (cleanup) or opens for writing (run) is a child of a folder called exactly this.
        private const string WorkRootName = "SimsHelperWork";

        // End anchors are \z, never $: in .NET, $ also matches just before a final line feed, so "4\n" would pass.
        private static readonly Regex JobIdShape = new Regex("^[A-Za-z0-9][A-Za-z0-9-]{0,63}\\z");
        private static readonly Regex PlainEnvValue = new Regex("^[A-Za-z0-9_.,:=-]{0,128}\\z");
        private static readonly Regex OwnEnvName = new Regex("^SIMSHELPER_[A-Z0-9_]{1,48}\\z");

        // The only names --env may set, besides SIMSHELPER_*. Flags and numbers only: none of them names a folder,
        // a search path or a program, so none can move TEMP or a profile folder or add code to load.
        private static readonly string[] AllowedEnvNames = new string[]
        {
            "CUDA_VISIBLE_DEVICES", "DO_NOT_TRACK", "HF_DATASETS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "HF_HUB_OFFLINE",
            "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS", "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "PYTHONHASHSEED",
            "PYTHONIOENCODING", "PYTHONUNBUFFERED", "PYTHONUTF8", "TRANSFORMERS_OFFLINE"
        };

        // ------------------------------------------------------------------------------------------------ Check

        public static string Check(SandboxSpec spec)
        {
            try
            {
                return CheckInner(spec);
            }
            catch (Exception e)
            {
                return "the request could not be checked (" + e.GetType().Name + ")";
            }
        }

        private static string CheckInner(SandboxSpec spec)
        {
            if (spec == null) return "no request";
            if (!Environment.Is64BitProcess || IntPtr.Size != 8) return "the launcher is not a 64-bit process";
            if (spec.Profile == "restricted")
                return "profile 'restricted' is not available: a restricted token alone leaves the network and her files readable, so it needs its own design";
            if (spec.Profile != "appcontainer") return "unknown profile";
            if (spec.JobId == null || !JobIdShape.IsMatch(spec.JobId)) return "bad job id";
            if (spec.MemoryBytes < MinMemoryBytes || spec.MemoryBytes > MaxMemoryBytes) return "memory limit out of range";
            if (spec.TimeSeconds < 1 || spec.TimeSeconds > MaxTimeSeconds) return "time limit out of range";

            // 1. Each path is a plain absolute path on a fixed local drive.
            string p = PathRules.SyntaxProblem(spec.ToolDir, true);
            if (p != null) return "tool folder " + p;
            p = PathRules.SyntaxProblem(spec.ExePath, false);
            if (p != null) return "exe " + p;
            p = PathRules.SyntaxProblem(spec.WorkRoot, true);
            if (p != null) return "work root " + p;
            if (spec.InputDir != null)
            {
                p = PathRules.SyntaxProblem(spec.InputDir, true);
                if (p != null) return "input folder " + p;
            }

            // 1b. Where the work folder may be: the same verdict cleanup uses (WorkPlaceProblem).
            p = WorkPlaceProblem(spec.WorkRoot, spec.JobId);
            if (p != null) return p;

            string tool = PathRules.Clean(spec.ToolDir);
            string exe = spec.ExePath;
            string root = PathRules.Clean(spec.WorkRoot);
            string input = spec.InputDir == null ? null : PathRules.Clean(spec.InputDir);
            string work = root + "\\" + spec.JobId;

            // 2. The work folder is exactly WorkRoot\JobId and the log is exactly WorkDir\log.txt.
            if (spec.WorkDir == null || !string.Equals(PathRules.Clean(spec.WorkDir), work, StringComparison.Ordinal))
                return "work folder is not work root + job id";
            if (spec.LogPath == null || !string.Equals(spec.LogPath, work + "\\log.txt", StringComparison.Ordinal))
                return "log is not log.txt in the work folder";
            if (work.Length > PathRules.MaxPathChars) return "work folder path is too long";

            // 3. The exe is a real .exe file strictly inside the tool folder.
            if (!exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return "exe is not a .exe file";
            if (!PathRules.Inside(exe, tool)) return "exe is not inside the tool folder";
            if (!Directory.Exists(tool)) return "tool folder not found";
            if (!File.Exists(exe)) return "exe not found";
            if (input != null && !Directory.Exists(input)) return "input folder not found";

            // 4. The three zones do not overlap: what the sandbox may write is never what it runs or reads.
            if (PathRules.Overlap(work, tool)) return "work folder and tool folder overlap";
            if (input != null && PathRules.Overlap(work, input)) return "work folder and input folder overlap";
            if (input != null && PathRules.Overlap(input, tool)) return "input folder and tool folder overlap";

            // 5. No link anywhere: every existing part is a plain folder or file, and the path Windows resolves is the
            //    path that was asked for (this also refuses 8.3 short names and subst drives).
            p = PathRules.LinkProblem(tool);
            if (p != null) return "tool folder " + p;
            p = PathRules.LinkProblem(exe);
            if (p != null) return "exe " + p;
            p = PathRules.LinkProblem(root);
            if (p != null) return "work root " + p;
            p = PathRules.FinalPathProblem(tool);
            if (p != null) return "tool folder " + p;
            p = PathRules.FinalPathProblem(exe);
            if (p != null) return "exe " + p;
            p = PathRules.FinalPathProblem(PathRules.DeepestExisting(root));
            if (p != null) return "work root " + p;
            if (input != null)
            {
                p = PathRules.LinkProblem(input);
                if (p != null) return "input folder " + p;
                p = PathRules.FinalPathProblem(input);
                if (p != null) return "input folder " + p;
            }
            if ((File.GetAttributes(exe) & FileAttributes.Directory) != 0) return "exe is a folder";

            // 6. A grant on one of these folders must never reach Windows, her profile or her documents.
            p = PathRules.ProtectedProblem(tool);
            if (p != null) return "tool folder " + p;
            p = PathRules.ProtectedProblem(work);
            if (p != null) return "work folder " + p;
            if (input != null)
            {
                p = PathRules.ProtectedProblem(input);
                if (p != null) return "input folder " + p;
            }

            // 7. Arguments and environment.
            if (spec.Args == null || spec.Env == null) return "missing arguments";
            foreach (string a in spec.Args)
            {
                if (a == null || a.IndexOf('\0') >= 0) return "an argument holds a NUL character";
            }
            if (ArgQuote.Join(exe, spec.Args).Length > MaxCommandLineChars) return "command line is too long";
            return EnvProblem(spec.Env);
        }

        // ------------------------------------------------------------------------------------------ CheckCleanup

        /// <summary>
        /// May "cleanup" delete workRoot\jobId? Returns why not, or null. It never throws and changes nothing on
        /// disk. The rules are the ones a run's work folder has to pass (WorkPlaceProblem), so cleanup can only
        /// delete a folder that a run could have made. A folder that is not there passes: nothing gets deleted.
        /// </summary>
        public static string CheckCleanup(string workRoot, string jobId)
        {
            try
            {
                return WorkPlaceProblem(workRoot, jobId);
            }
            catch (Exception e)
            {
                return "the cleanup could not be checked (" + e.GetType().Name + ")";
            }
        }

        /// <summary>
        /// The one verdict on where a job's work folder (workRoot\jobId) may be, for run and for cleanup alike.
        /// Fail closed: anything that cannot be checked is a refusal (the callers turn an exception into one).
        /// </summary>
        private static string WorkPlaceProblem(string workRoot, string jobId)
        {
            if (jobId == null || !JobIdShape.IsMatch(jobId)) return "bad job id";

            // 1. Text: a plain absolute path on a fixed local drive, for the root and for root + job id. The second
            //    check is what refuses a job id that is a device name (NUL, CON, COM1 ...).
            string p = PathRules.SyntaxProblem(workRoot, true);
            if (p != null) return "work root " + p;
            string root = PathRules.Clean(workRoot);
            string work = root + "\\" + jobId;
            p = PathRules.SyntaxProblem(work, false);
            if (p != null) return "work folder " + p;

            // 2. No link on any existing part, from the drive down to the work folder itself, and nothing but
            //    folders on the way.
            p = PathRules.LinkProblem(root);
            if (p != null) return "work root " + p;
            p = PathRules.LinkProblem(work);
            if (p != null) return "work folder " + p;
            if (File.Exists(root)) return "work root is a file";
            p = PathRules.FinalPathProblem(PathRules.DeepestExisting(root));
            if (p != null) return "work root " + p;
            if (Directory.Exists(work))
            {
                p = PathRules.FinalPathProblem(work);
                if (p != null) return "work folder " + p;
            }
            else if (File.Exists(work))
            {
                return "work folder is a file";
            }

            // 3. Neither the root nor the work folder is, holds, or (for Windows, Documents, Desktop) sits inside a
            //    protected folder.
            p = PathRules.ProtectedProblem(root);
            if (p != null) return "work root " + p;
            p = PathRules.ProtectedProblem(work);
            if (p != null) return "work folder " + p;

            // 4. The root is a folder called SimsHelperWork, letter for letter.
            string name = root.Substring(root.LastIndexOf('\\') + 1);
            if (!string.Equals(name, WorkRootName, StringComparison.Ordinal)) return "work root is not a folder named " + WorkRootName;
            return null;
        }

        /// <summary>--env may set a short list of flags and SIMSHELPER_* values, and nothing the launcher sets itself.</summary>
        private static string EnvProblem(SortedDictionary<string, string> env)
        {
            if (env.Count > MaxEnvEntries) return "too many --env entries";
            foreach (KeyValuePair<string, string> kv in env)
            {
                string name = kv.Key;
                string value = kv.Value;
                if (name == null || value == null) return "bad --env entry";
                if (OwnEnvName.IsMatch(name))
                {
                    if (value.Length > 1024) return "--env " + name + " is too long";
                    foreach (char c in value)
                    {
                        if (c < 0x20 || c == 0x7f) return "--env " + name + " holds a control character";
                    }
                    continue;
                }
                bool allowed = false;
                foreach (string ok in AllowedEnvNames)
                {
                    if (string.Equals(ok, name, StringComparison.Ordinal)) allowed = true;
                }
                if (!allowed) return "--env may not set " + Printable(name);
                if (!PlainEnvValue.IsMatch(value)) return "--env " + name + " has a value that is not a plain flag";
            }
            return null;
        }

        private static string Printable(string s)
        {
            StringBuilder sb = new StringBuilder();
            foreach (char c in s)
            {
                if (sb.Length >= 40) break;
                sb.Append(c > 0x20 && c < 0x7f ? c : '?');
            }
            return sb.ToString();
        }

        // -------------------------------------------------------------------------------------------------- Run

        public static SandboxResult Run(SandboxSpec spec)
        {
            RunState st = new RunState();
            SandboxResult r;
            try
            {
                r = Launch(spec, st);
            }
            catch (Exception e)
            {
                r = SandboxResult.Failed("sandbox setup: " + e.GetType().Name + ": " + e.Message);
            }
            finally
            {
                st.Release();
            }
            string left = st.RemoveJobGrants();
            if (left != null && r.Detail == null) r.Detail = left;
            return r;
        }

        private static SandboxResult Launch(SandboxSpec spec, RunState st)
        {
            string refusal = Check(spec);
            if (refusal != null) return SandboxResult.Failed("check: " + refusal);
            string layout = Native.LayoutProblem();
            if (layout != null) return SandboxResult.Failed(layout);

            string tool = PathRules.Clean(spec.ToolDir);
            string input = spec.InputDir == null ? null : PathRules.Clean(spec.InputDir);
            string work = PathRules.Clean(spec.WorkDir);

            // The work folder exists now (Program.cs made it): it must be a plain, empty folder at its own name.
            if (!Directory.Exists(work)) return SandboxResult.Failed("work folder not found");
            string p = PathRules.LinkProblem(work);
            if (p == null) p = PathRules.FinalPathProblem(work);
            if (p != null) return SandboxResult.Failed("work folder " + p);
            if (Directory.GetFileSystemEntries(work).Length != 0) return SandboxResult.Failed("work folder is not empty");

            // 1. The container's SID. Zero capabilities are passed at creation and again at process start.
            int createHr = Native.CreateAppContainerProfile(ContainerName, ContainerDisplayName, ContainerDescription,
                IntPtr.Zero, 0, out st.SidPtr);
            if (createHr != 0 || st.SidPtr == IntPtr.Zero)
            {
                st.SidPtr = IntPtr.Zero;
                int deriveHr = Native.DeriveAppContainerSidFromAppContainerName(ContainerName, out st.SidPtr);
                if (deriveHr != 0 || st.SidPtr == IntPtr.Zero)
                {
                    st.SidPtr = IntPtr.Zero;
                    return SandboxResult.Failed("DeriveAppContainerSidFromAppContainerName: 0x" + deriveHr.ToString("x8")
                        + " (CreateAppContainerProfile: 0x" + createHr.ToString("x8") + ")");
                }
            }
            SecurityIdentifier sid = new SecurityIdentifier(st.SidPtr);
            // A package SID is S-1-15-2-<seven or more parts>. Anything else (above all the "all packages" groups
            // S-1-15-2-1 and S-1-15-2-2) must never receive a grant.
            if (!sid.Value.StartsWith("S-1-15-2-", StringComparison.Ordinal) || sid.Value.Split('-').Length < 11)
                return SandboxResult.Failed("unexpected container SID shape");

            // 2. Folders the child may use, all inside the work folder.
            string priv = work + "\\" + PrivateFolder;
            string tmp = priv + "\\tmp";
            string home = priv + "\\home";
            string roaming = home + "\\AppData\\Roaming";
            string local = home + "\\AppData\\Local";
            string blender = priv + "\\blender";
            foreach (string d in new string[] { tmp, roaming, local, blender + "\\config", blender + "\\scripts", blender + "\\datafiles" })
            {
                Directory.CreateDirectory(d);
            }

            // 3. Grants. Each is made exact: one inheritable allow entry for the container, with these rights only.
            //    The tool folder is checked first and written only when the entry is missing or wrong.
            Acl.MakeExact(tool, sid, FileSystemRights.ReadAndExecute);
            string writable = Acl.ContainerWriteProblem(tool);
            if (writable != null) return SandboxResult.Failed("tool folder " + writable);
            st.Sid = sid;
            if (input != null)
            {
                st.GrantedInput = input;
                Acl.MakeExact(input, sid, FileSystemRights.Read);
            }
            st.GrantedWork = work;
            Acl.MakeExact(work, sid, FileSystemRights.Modify);

            // 4. Handles the child inherits: NUL as stdin, the log as stdout and stderr. Nothing else.
            st.Log = Native.Open(spec.LogPath, Native.FILE_APPEND_DATA | Native.SYNCHRONIZE | Native.FILE_READ_ATTRIBUTES,
                Native.FILE_SHARE_READ | Native.FILE_SHARE_WRITE | Native.FILE_SHARE_DELETE, Native.CREATE_NEW, Native.FILE_ATTRIBUTE_NORMAL, true);
            if (st.Log == Native.INVALID_HANDLE_VALUE) return SandboxResult.Failed(Step("CreateFile(log)"));
            st.Nul = Native.Open("NUL", Native.GENERIC_READ, Native.FILE_SHARE_READ | Native.FILE_SHARE_WRITE, Native.OPEN_EXISTING, 0, true);
            if (st.Nul == Native.INVALID_HANDLE_VALUE) return SandboxResult.Failed(Step("CreateFile(NUL)"));

            // 5. The job: one process, memory limit, kill on close, no breakaway flag, no UI reach outside the job.
            st.Job = Native.CreateJobObjectW(IntPtr.Zero, null);
            if (st.Job == IntPtr.Zero) return SandboxResult.Failed(Step("CreateJobObject"));
            Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = Native.JOB_OBJECT_LIMIT_ACTIVE_PROCESS | Native.JOB_OBJECT_LIMIT_PROCESS_MEMORY
                | Native.JOB_OBJECT_LIMIT_JOB_MEMORY | Native.JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION | Native.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            limits.ProcessMemoryLimit = new UIntPtr((ulong)spec.MemoryBytes);
            limits.JobMemoryLimit = new UIntPtr((ulong)spec.MemoryBytes);
            if (!Native.SetJobLimits(st.Job, Native.JobObjectExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
                return SandboxResult.Failed(Step("SetInformationJobObject(limits)"));
            Native.JOBOBJECT_BASIC_UI_RESTRICTIONS ui = new Native.JOBOBJECT_BASIC_UI_RESTRICTIONS();
            ui.UIRestrictionsClass = Native.JOB_OBJECT_UILIMIT_ALL;
            if (!Native.SetJobUi(st.Job, Native.JobObjectBasicUIRestrictions, ref ui, (uint)Marshal.SizeOf(typeof(Native.JOBOBJECT_BASIC_UI_RESTRICTIONS))))
                return SandboxResult.Failed(Step("SetInformationJobObject(ui)"));
            st.Port = Native.CreateIoCompletionPort(Native.INVALID_HANDLE_VALUE, IntPtr.Zero, UIntPtr.Zero, 1);
            if (st.Port == IntPtr.Zero) return SandboxResult.Failed(Step("CreateIoCompletionPort"));
            Native.JOBOBJECT_ASSOCIATE_COMPLETION_PORT assoc = new Native.JOBOBJECT_ASSOCIATE_COMPLETION_PORT();
            assoc.CompletionKey = st.Job;
            assoc.CompletionPort = st.Port;
            if (!Native.SetJobPort(st.Job, Native.JobObjectAssociateCompletionPortInformation, ref assoc, (uint)Marshal.SizeOf(typeof(Native.JOBOBJECT_ASSOCIATE_COMPLETION_PORT))))
                return SandboxResult.Failed(Step("SetInformationJobObject(port)"));

            // 6. Process attributes: the container with no capabilities, the handle list, no child processes.
            Native.SECURITY_CAPABILITIES caps = new Native.SECURITY_CAPABILITIES();
            caps.AppContainerSid = st.SidPtr;
            caps.Capabilities = IntPtr.Zero;
            caps.CapabilityCount = 0;
            st.CapsMem = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Native.SECURITY_CAPABILITIES)));
            Marshal.StructureToPtr(caps, st.CapsMem, false);
            st.HandleMem = Marshal.AllocHGlobal(2 * IntPtr.Size);
            Marshal.WriteIntPtr(st.HandleMem, 0, st.Nul);
            Marshal.WriteIntPtr(st.HandleMem, IntPtr.Size, st.Log);
            st.PolicyMem = Marshal.AllocHGlobal(4);
            Marshal.WriteInt32(st.PolicyMem, (int)Native.PROCESS_CREATION_CHILD_PROCESS_RESTRICTED);

            IntPtr listSize = IntPtr.Zero;
            Native.InitializeProcThreadAttributeList(IntPtr.Zero, 3, 0, ref listSize);
            if (listSize == IntPtr.Zero) return SandboxResult.Failed(Step("InitializeProcThreadAttributeList(size)"));
            st.AttrList = Marshal.AllocHGlobal(listSize);
            if (!Native.InitializeProcThreadAttributeList(st.AttrList, 3, 0, ref listSize))
                return SandboxResult.Failed(Step("InitializeProcThreadAttributeList"));
            st.AttrListReady = true;
            if (!Native.UpdateProcThreadAttribute(st.AttrList, 0, (IntPtr)Native.PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                    st.CapsMem, (IntPtr)Marshal.SizeOf(typeof(Native.SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero))
                return SandboxResult.Failed(Step("UpdateProcThreadAttribute(security capabilities)"));
            if (!Native.UpdateProcThreadAttribute(st.AttrList, 0, (IntPtr)Native.PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                    st.HandleMem, (IntPtr)(2 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                return SandboxResult.Failed(Step("UpdateProcThreadAttribute(handle list)"));
            if (!Native.UpdateProcThreadAttribute(st.AttrList, 0, (IntPtr)Native.PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY,
                    st.PolicyMem, (IntPtr)4, IntPtr.Zero, IntPtr.Zero))
                return SandboxResult.Failed(Step("UpdateProcThreadAttribute(child process policy)"));

            // 7. Environment and command line.
            st.EnvMem = EnvBlock(spec, tmp, home, roaming, local, blender);
            st.CmdMem = Marshal.StringToHGlobalUni(ArgQuote.Join(spec.ExePath, spec.Args));

            Native.STARTUPINFOEX si = new Native.STARTUPINFOEX();
            si.StartupInfo.cb = Marshal.SizeOf(typeof(Native.STARTUPINFOEX));
            si.StartupInfo.dwFlags = Native.STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = st.Nul;
            si.StartupInfo.hStdOutput = st.Log;
            si.StartupInfo.hStdError = st.Log;
            si.lpAttributeList = st.AttrList;

            // 8. Start suspended, put it in the job, verify both boundaries, and only then let it run.
            uint flags = Native.CREATE_SUSPENDED | Native.EXTENDED_STARTUPINFO_PRESENT | Native.CREATE_UNICODE_ENVIRONMENT | ConsoleFlag;
            st.ChildMayBeAlive = true; // set first: if CreateProcess half-succeeds, Release still ends whatever exists
            if (!Native.CreateProcessW(spec.ExePath, st.CmdMem, IntPtr.Zero, IntPtr.Zero, true, flags, st.EnvMem, work, ref si, out st.Child))
            {
                string why = Step("CreateProcess");
                st.ChildMayBeAlive = false;
                return SandboxResult.Failed(why);
            }
            if (!Native.AssignProcessToJobObject(st.Job, st.Child.hProcess))
            {
                string why = Step("AssignProcessToJobObject");
                bool launcherInJob;
                if (Native.IsProcessInJob(Native.GetCurrentProcess(), IntPtr.Zero, out launcherInJob) && launcherInJob)
                    why += " (the launcher itself is inside a job)";
                return SandboxResult.Failed(why);
            }
            bool inJob;
            if (!Native.IsProcessInJob(st.Child.hProcess, st.Job, out inJob)) return SandboxResult.Failed(Step("IsProcessInJob"));
            if (!inJob) return SandboxResult.Failed("the child is not in its job");
            string token = TokenProblem(st.Child.hProcess);
            if (token != null) return SandboxResult.Failed(token);

            Stopwatch clock = Stopwatch.StartNew();
            if (Native.ResumeThread(st.Child.hThread) == 0xFFFFFFFF) return SandboxResult.Failed(Step("ResumeThread"));

            // 9. Wait. From here every outcome was held by the boundary.
            SandboxResult r = new SandboxResult();
            r.Boundary = BoundaryAppContainer;
            long limitMs = (long)spec.TimeSeconds * 1000;
            bool memory = false;
            bool timeout = false;
            while (true)
            {
                if (NextJobMessage(st.Port, 100) == MessageMemory)
                {
                    memory = true;
                    break;
                }
                uint wait = Native.WaitForSingleObject(st.Child.hProcess, 0);
                if (wait == Native.WAIT_OBJECT_0) break;
                if (wait != Native.WAIT_TIMEOUT)
                {
                    r.Status = "failed";
                    r.Detail = Step("WaitForSingleObject");
                    return r; // Release ends the child
                }
                if (clock.ElapsedMilliseconds >= limitMs)
                {
                    timeout = true;
                    break;
                }
            }
            if (memory || timeout)
            {
                Native.TerminateJobObject(st.Job, 1);
                Native.WaitForSingleObject(st.Child.hProcess, 5000);
            }
            if (Native.WaitForSingleObject(st.Child.hProcess, 0) == Native.WAIT_OBJECT_0) st.ChildMayBeAlive = false;
            // A memory message can arrive just before a clean-looking exit: one last look.
            for (int seen = 0; seen < 64; seen++)
            {
                int message = NextJobMessage(st.Port, 0);
                if (message == MessageNone) break;
                if (message == MessageMemory) memory = true;
            }

            if (memory)
            {
                r.Status = "memory";
                return r;
            }
            if (timeout)
            {
                r.Status = "timeout";
                return r;
            }
            uint code;
            if (!Native.GetExitCodeProcess(st.Child.hProcess, out code))
            {
                r.Status = "failed";
                r.Detail = Step("GetExitCodeProcess");
                return r;
            }
            r.Status = "exited";
            r.ExitCode = unchecked((int)code);
            return r;
        }

        private const int MessageNone = 0;
        private const int MessageOther = 1;
        private const int MessageMemory = 2;

        /// <summary>Reads one job message: none within the wait, the memory limit was hit, or anything else.</summary>
        private static int NextJobMessage(IntPtr port, uint waitMs)
        {
            uint message;
            UIntPtr key;
            IntPtr overlapped;
            if (!Native.GetQueuedCompletionStatus(port, out message, out key, out overlapped, waitMs)) return MessageNone;
            if (message == Native.JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT || message == Native.JOB_OBJECT_MSG_JOB_MEMORY_LIMIT) return MessageMemory;
            return MessageOther;
        }

        /// <summary>Before the child runs: its token must be an AppContainer token that holds no capability.</summary>
        private static string TokenProblem(IntPtr process)
        {
            IntPtr token;
            if (!Native.OpenProcessToken(process, Native.TOKEN_QUERY, out token)) return Step("OpenProcessToken");
            IntPtr buffer = Marshal.AllocHGlobal(1024);
            try
            {
                uint isContainer;
                uint returned;
                if (!Native.GetTokenDword(token, Native.TokenIsAppContainer, out isContainer, 4, out returned)) return Step("GetTokenInformation(is app container)");
                if (isContainer == 0) return "the child is not in an AppContainer";
                if (!Native.GetTokenBuffer(token, Native.TokenCapabilities, buffer, 1024, out returned)) return Step("GetTokenInformation(capabilities)");
                if (Marshal.ReadInt32(buffer, 0) != 0) return "the child's AppContainer holds capabilities";
                return null;
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
                Native.CloseHandle(token);
            }
        }

        /// <summary>The whole environment of the child. Nothing comes from the launcher's own environment.</summary>
        private static IntPtr EnvBlock(SandboxSpec spec, string tmp, string home, string roaming, string local, string blender)
        {
            string windows = PathRules.Clean(Environment.GetFolderPath(Environment.SpecialFolder.Windows));
            string system32 = PathRules.Clean(Environment.SystemDirectory);
            if (windows.Length < 4 || system32.Length < 4) throw new InvalidOperationException("no Windows folder");
            SortedDictionary<string, string> env = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            env["SystemRoot"] = windows;
            env["windir"] = windows;
            env["SystemDrive"] = windows.Substring(0, 2);
            env["PATH"] = system32;
            env["OS"] = "Windows_NT";
            env["PROCESSOR_ARCHITECTURE"] = "AMD64";
            env["NUMBER_OF_PROCESSORS"] = Environment.ProcessorCount.ToString(System.Globalization.CultureInfo.InvariantCulture);
            env["TEMP"] = tmp;
            env["TMP"] = tmp;
            env["APPDATA"] = roaming;
            env["LOCALAPPDATA"] = local;
            env["USERPROFILE"] = home;
            env["HOME"] = home;
            env["BLENDER_USER_RESOURCES"] = blender;
            env["BLENDER_USER_CONFIG"] = blender + "\\config";
            env["BLENDER_USER_SCRIPTS"] = blender + "\\scripts";
            env["BLENDER_USER_DATAFILES"] = blender + "\\datafiles";
            env["PYTHONNOUSERSITE"] = "1";
            env["PYTHONDONTWRITEBYTECODE"] = "1";
            foreach (KeyValuePair<string, string> kv in spec.Env)
            {
                // Check allowed these names, and none of them is one of ours. Refuse rather than overwrite if that ever changes.
                if (env.ContainsKey(kv.Key)) throw new InvalidOperationException("--env would replace " + kv.Key);
                env[kv.Key] = kv.Value;
            }
            StringBuilder sb = new StringBuilder();
            foreach (KeyValuePair<string, string> kv in env)
            {
                // Check refused these already. Checked again where the block is built: no empty name, no '=' in a
                // name, and no control character (NUL and line feed included) anywhere.
                if (kv.Key.Length == 0 || kv.Key.IndexOf('=') >= 0 || HasControlChar(kv.Key) || HasControlChar(kv.Value))
                    throw new InvalidOperationException("bad environment entry");
                sb.Append(kv.Key).Append('=').Append(kv.Value).Append('\0');
            }
            sb.Append('\0');
            char[] chars = sb.ToString().ToCharArray();
            IntPtr mem = Marshal.AllocHGlobal(chars.Length * 2);
            Marshal.Copy(chars, 0, mem, chars.Length);
            return mem;
        }

        private static bool HasControlChar(string s)
        {
            foreach (char c in s)
            {
                if (c < 0x20 || c == 0x7f) return true;
            }
            return false;
        }

        /// <summary>"Step: Win32 error", read straight after the failed call.</summary>
        private static string Step(string step)
        {
            return step + ": " + Marshal.GetLastWin32Error().ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        /// <summary>Everything one start holds. Release ends a child that may still be alive, then frees the rest.</summary>
        private sealed class RunState
        {
            public IntPtr SidPtr = IntPtr.Zero;
            public SecurityIdentifier Sid;
            public string GrantedInput;
            public string GrantedWork;
            public IntPtr Log = Native.INVALID_HANDLE_VALUE;
            public IntPtr Nul = Native.INVALID_HANDLE_VALUE;
            public IntPtr Job = IntPtr.Zero;
            public IntPtr Port = IntPtr.Zero;
            public IntPtr AttrList = IntPtr.Zero;
            public bool AttrListReady;
            public IntPtr CapsMem = IntPtr.Zero;
            public IntPtr HandleMem = IntPtr.Zero;
            public IntPtr PolicyMem = IntPtr.Zero;
            public IntPtr EnvMem = IntPtr.Zero;
            public IntPtr CmdMem = IntPtr.Zero;
            public Native.PROCESS_INFORMATION Child;
            public bool ChildMayBeAlive;

            public void Release()
            {
                // A child that was started but not seen to exit is ended here, whether or not it reached the job.
                if (ChildMayBeAlive)
                {
                    if (Child.hProcess != IntPtr.Zero) Native.TerminateProcess(Child.hProcess, 1);
                    if (Job != IntPtr.Zero) Native.TerminateJobObject(Job, 1);
                    if (Child.hProcess != IntPtr.Zero) Native.WaitForSingleObject(Child.hProcess, 5000);
                    ChildMayBeAlive = false;
                }
                if (Child.hThread != IntPtr.Zero) Native.CloseHandle(Child.hThread);
                if (Child.hProcess != IntPtr.Zero) Native.CloseHandle(Child.hProcess);
                Child.hThread = IntPtr.Zero;
                Child.hProcess = IntPtr.Zero;
                if (Job != IntPtr.Zero) Native.CloseHandle(Job); // kill on close: nothing in the job outlives this
                Job = IntPtr.Zero;
                if (Port != IntPtr.Zero) Native.CloseHandle(Port);
                Port = IntPtr.Zero;
                if (Log != Native.INVALID_HANDLE_VALUE) Native.CloseHandle(Log);
                Log = Native.INVALID_HANDLE_VALUE;
                if (Nul != Native.INVALID_HANDLE_VALUE) Native.CloseHandle(Nul);
                Nul = Native.INVALID_HANDLE_VALUE;
                if (AttrListReady) Native.DeleteProcThreadAttributeList(AttrList);
                AttrListReady = false;
                Free(ref AttrList);
                Free(ref CapsMem);
                Free(ref HandleMem);
                Free(ref PolicyMem);
                Free(ref EnvMem);
                Free(ref CmdMem);
                if (SidPtr != IntPtr.Zero) Native.FreeSid(SidPtr);
                SidPtr = IntPtr.Zero;
            }

            private static void Free(ref IntPtr mem)
            {
                if (mem != IntPtr.Zero) Marshal.FreeHGlobal(mem);
                mem = IntPtr.Zero;
            }

            /// <summary>
            /// The container SID is the same for every job, so the per-job grants are taken back once the child is
            /// gone: a later job cannot read this job's input or work folder. The tool folder's grant stays.
            /// Returns a note when a grant could not be removed, else null.
            /// </summary>
            public string RemoveJobGrants()
            {
                string note = null;
                foreach (string dir in new string[] { GrantedInput, GrantedWork })
                {
                    if (dir == null || Sid == null) continue;
                    try
                    {
                        if (Directory.Exists(dir)) Acl.Remove(dir, Sid);
                    }
                    catch (Exception e)
                    {
                        note = "note: a job folder grant could not be removed (" + e.GetType().Name + ")";
                    }
                }
                GrantedInput = null;
                GrantedWork = null;
                return note;
            }
        }
    }

    /// <summary>Folder grants for the container SID, through .NET's own access-control classes.</summary>
    internal static class Acl
    {
        private const InheritanceFlags Inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

        private const FileSystemRights WriteRights = FileSystemRights.WriteData | FileSystemRights.AppendData
            | FileSystemRights.WriteExtendedAttributes | FileSystemRights.WriteAttributes | FileSystemRights.Delete
            | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        private const int GenericWriteOrAll = 0x50000000; // GENERIC_WRITE | GENERIC_ALL, as inherit-only entries can carry them

        /// <summary>
        /// Leaves exactly one explicit entry for the SID on the folder: allow, these rights, inherited by everything
        /// below. Reads first and writes only when the entry is missing or different.
        /// </summary>
        public static void MakeExact(string dir, SecurityIdentifier sid, FileSystemRights rights)
        {
            DirectorySecurity sec = Directory.GetAccessControl(dir, AccessControlSections.Access);
            int mine = 0;
            bool exact = false;
            foreach (FileSystemAccessRule rule in sec.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            {
                if (!sid.Equals(rule.IdentityReference as SecurityIdentifier)) continue;
                mine++;
                if (rule.AccessControlType == AccessControlType.Allow
                    && (rule.FileSystemRights | FileSystemRights.Synchronize) == (rights | FileSystemRights.Synchronize)
                    && rule.InheritanceFlags == Inherit && rule.PropagationFlags == PropagationFlags.None)
                {
                    exact = true;
                }
            }
            if (exact && mine == 1) return;
            if (mine > 0) sec.PurgeAccessRules(sid);
            sec.AddAccessRule(new FileSystemAccessRule(sid, rights, Inherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(dir, sec);
        }

        public static void Remove(string dir, SecurityIdentifier sid)
        {
            DirectorySecurity sec = Directory.GetAccessControl(dir, AccessControlSections.Access);
            bool mine = false;
            foreach (FileSystemAccessRule rule in sec.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            {
                if (sid.Equals(rule.IdentityReference as SecurityIdentifier)) mine = true;
            }
            if (!mine) return;
            sec.PurgeAccessRules(sid);
            Directory.SetAccessControl(dir, sec);
        }

        /// <summary>
        /// The folder whose programs get run must not be writable by any AppContainer or capability SID (S-1-15-*),
        /// whether the entry sits on the folder or is inherited from above. Returns the problem, or null.
        /// </summary>
        public static string ContainerWriteProblem(string dir)
        {
            DirectorySecurity sec = Directory.GetAccessControl(dir, AccessControlSections.Access);
            foreach (FileSystemAccessRule rule in sec.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            {
                if (rule.AccessControlType != AccessControlType.Allow) continue;
                if (!rule.IdentityReference.Value.StartsWith("S-1-15-", StringComparison.Ordinal)) continue;
                if ((rule.FileSystemRights & WriteRights) != 0 || ((int)rule.FileSystemRights & GenericWriteOrAll) != 0)
                    return "can be written by an app container (" + rule.IdentityReference.Value + ")";
            }
            return null;
        }
    }

    /// <summary>Path rules. Every method returns the problem as text, or null.</summary>
    internal static class PathRules
    {
        public const int MaxPathChars = 200;
        private static readonly Regex DriveStart = new Regex("^[A-Za-z]:\\\\");
        private static readonly Regex DeviceName = new Regex("^(CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3]|CONIN\\$|CONOUT\\$)(\\..*)?\\z",
            RegexOptions.IgnoreCase | RegexOptions.Singleline);

        /// <summary>The path without one trailing backslash.</summary>
        public static string Clean(string p)
        {
            if (p != null && p.Length > 3 && p[p.Length - 1] == '\\') return p.Substring(0, p.Length - 1);
            return p;
        }

        /// <summary>True when child is strictly below parent (case-insensitive, at a separator).</summary>
        public static bool Inside(string child, string parent)
        {
            return child.Length > parent.Length + 1 && child.StartsWith(parent + "\\", StringComparison.OrdinalIgnoreCase);
        }

        public static bool SameOrInside(string child, string parent)
        {
            return string.Equals(child, parent, StringComparison.OrdinalIgnoreCase) || Inside(child, parent);
        }

        public static bool Overlap(string a, string b)
        {
            return SameOrInside(a, b) || SameOrInside(b, a);
        }

        /// <summary>
        /// Text rules only: an absolute path on a fixed local drive, in its plain form. Refuses UNC and device paths
        /// (\\server, \\?\, \\.\), '/', '..', stream colons, device names, and parts Windows would rewrite.
        /// </summary>
        public static string SyntaxProblem(string p, bool folder)
        {
            if (string.IsNullOrEmpty(p)) return "is missing";
            if (p.Length > MaxPathChars) return "path is too long";
            if (!DriveStart.IsMatch(p)) return "is not an absolute path on a drive letter";
            for (int i = 0; i < p.Length; i++)
            {
                char c = p[i];
                if (c < 0x20 || c == 0x7f || c == '/' || c == '<' || c == '>' || c == '|' || c == '"' || c == '*' || c == '?')
                    return "holds a character that is not allowed";
                if (c == ':' && i != 1) return "holds a second colon";
            }
            string[] parts = p.Substring(3).Split('\\');
            int count = parts.Length;
            if (parts[count - 1].Length == 0)
            {
                if (!folder) return "ends with a backslash";
                count--;
            }
            if (count == 0) return "is a drive root";
            for (int i = 0; i < count; i++)
            {
                string part = parts[i];
                if (part.Length == 0) return "holds an empty part";
                char last = part[part.Length - 1];
                if (last == '.' || last == ' ') return "holds a part ending in a dot or a space"; // includes "." and ".."
                if (DeviceName.IsMatch(part)) return "holds a device name";
            }
            if (!string.Equals(Clean(Path.GetFullPath(p)), Clean(p), StringComparison.Ordinal)) return "is not in its plain form";
            if (new DriveInfo(p.Substring(0, 3)).DriveType != DriveType.Fixed) return "is not on a fixed local drive";
            return null;
        }

        /// <summary>No existing part of the path, from the drive down, is a link (reparse point).</summary>
        public static string LinkProblem(string path)
        {
            string[] parts = Clean(path).Substring(3).Split('\\');
            string current = path.Substring(0, 2);
            foreach (string part in parts)
            {
                current = current + "\\" + part;
                FileAttributes attributes;
                try
                {
                    attributes = File.GetAttributes(current);
                }
                catch (FileNotFoundException)
                {
                    return null; // the rest does not exist yet
                }
                catch (DirectoryNotFoundException)
                {
                    return null;
                }
                if ((attributes & FileAttributes.ReparsePoint) != 0) return "goes through a link";
            }
            return null;
        }

        /// <summary>The path Windows resolves for an existing file or folder is the same path, letter for letter (case aside).</summary>
        public static string FinalPathProblem(string path)
        {
            string clean = Clean(path);
            IntPtr h = Native.Open(clean, 0, Native.FILE_SHARE_READ | Native.FILE_SHARE_WRITE | Native.FILE_SHARE_DELETE,
                Native.OPEN_EXISTING, Native.FILE_FLAG_BACKUP_SEMANTICS, false);
            if (h == Native.INVALID_HANDLE_VALUE) return "could not be opened to check it";
            try
            {
                StringBuilder sb = new StringBuilder(1024);
                uint n = Native.GetFinalPathNameByHandleW(h, sb, 1024, 0);
                if (n == 0 || n >= 1024) return "could not be resolved";
                if (!string.Equals(sb.ToString(), "\\\\?\\" + clean, StringComparison.OrdinalIgnoreCase)) return "resolves to a different place";
                return null;
            }
            finally
            {
                Native.CloseHandle(h);
            }
        }

        /// <summary>The path itself, or its nearest parent that exists.</summary>
        public static string DeepestExisting(string path)
        {
            string current = Clean(path);
            while (!Directory.Exists(current))
            {
                if (File.Exists(current)) throw new IOException("a file is in the way");
                string parent = Path.GetDirectoryName(current);
                if (string.IsNullOrEmpty(parent) || parent.Length >= current.Length) throw new IOException("no existing parent");
                current = Clean(parent);
            }
            return current;
        }

        /// <summary>A folder that gets a grant must not hold Windows, her profile or her documents, nor sit inside Windows.</summary>
        public static string ProtectedProblem(string dir)
        {
            Environment.SpecialFolder[] folders = new Environment.SpecialFolder[]
            {
                Environment.SpecialFolder.Windows, Environment.SpecialFolder.UserProfile, Environment.SpecialFolder.MyDocuments,
                Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolder.ApplicationData,
                Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolder.CommonApplicationData,
                Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86
            };
            foreach (Environment.SpecialFolder f in folders)
            {
                string known = Clean(Environment.GetFolderPath(f));
                if (string.IsNullOrEmpty(known)) continue;
                if (SameOrInside(known, dir)) return "holds a protected folder (" + f.ToString() + ")";
            }
            string windows = Clean(Environment.GetFolderPath(Environment.SpecialFolder.Windows));
            if (string.IsNullOrEmpty(windows)) return "could not be compared with the Windows folder";
            if (SameOrInside(dir, windows)) return "is inside the Windows folder";
            // Her Sims 4 folder lives in Documents: the launcher never changes a grant anywhere in there, or on the Desktop.
            string documents = Clean(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments));
            if (!string.IsNullOrEmpty(documents) && SameOrInside(dir, documents)) return "is inside Documents";
            string desktop = Clean(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
            if (!string.IsNullOrEmpty(desktop) && SameOrInside(dir, desktop)) return "is inside the Desktop";
            return null;
        }
    }

    /// <summary>Win32 declarations (x64 only; LayoutProblem checks the struct sizes before any is used).</summary>
    internal static class Native
    {
        public static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);

        public const uint GENERIC_READ = 0x80000000;
        public const uint FILE_APPEND_DATA = 0x0004;
        public const uint FILE_READ_ATTRIBUTES = 0x0080;
        public const uint SYNCHRONIZE = 0x00100000;
        public const uint FILE_SHARE_READ = 1;
        public const uint FILE_SHARE_WRITE = 2;
        public const uint FILE_SHARE_DELETE = 4;
        public const uint CREATE_NEW = 1;
        public const uint OPEN_EXISTING = 3;
        public const uint FILE_ATTRIBUTE_NORMAL = 0x80;
        public const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;

        public const uint CREATE_SUSPENDED = 0x00000004;
        public const uint DETACHED_PROCESS = 0x00000008;
        public const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        public const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
        public const uint CREATE_NO_WINDOW = 0x08000000;
        public const int STARTF_USESTDHANDLES = 0x00000100;

        public const int PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002;
        public const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
        public const int PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY = 0x0002000E;
        public const uint PROCESS_CREATION_CHILD_PROCESS_RESTRICTED = 1;

        public const int JobObjectBasicUIRestrictions = 4;
        public const int JobObjectAssociateCompletionPortInformation = 7;
        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
        public const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
        public const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
        public const uint JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
        public const uint JOB_OBJECT_UILIMIT_ALL = 0x000000FF; // handles, clipboard read and write, system parameters, display settings, global atoms, desktop, exit windows
        public const uint JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT = 9;
        public const uint JOB_OBJECT_MSG_JOB_MEMORY_LIMIT = 10;

        public const uint WAIT_OBJECT_0 = 0;
        public const uint WAIT_TIMEOUT = 258;
        public const uint TOKEN_QUERY = 0x0008;
        public const int TokenIsAppContainer = 29;
        public const int TokenCapabilities = 30;

        [StructLayout(LayoutKind.Sequential)]
        public struct SECURITY_ATTRIBUTES
        {
            public int nLength;
            public IntPtr lpSecurityDescriptor;
            public int bInheritHandle;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct STARTUPINFO
        {
            public int cb;
            public IntPtr lpReserved;
            public IntPtr lpDesktop;
            public IntPtr lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct STARTUPINFOEX
        {
            public STARTUPINFO StartupInfo;
            public IntPtr lpAttributeList;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct SECURITY_CAPABILITIES
        {
            public IntPtr AppContainerSid;
            public IntPtr Capabilities;
            public uint CapabilityCount;
            public uint Reserved;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_UI_RESTRICTIONS
        {
            public uint UIRestrictionsClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_ASSOCIATE_COMPLETION_PORT
        {
            public IntPtr CompletionKey;
            public IntPtr CompletionPort;
        }

        /// <summary>A wrong struct layout becomes a readable failure, not a wild write.</summary>
        public static string LayoutProblem()
        {
            string p = SizeProblem(typeof(SECURITY_ATTRIBUTES), 24);
            if (p == null) p = SizeProblem(typeof(STARTUPINFO), 104);
            if (p == null) p = SizeProblem(typeof(STARTUPINFOEX), 112);
            if (p == null) p = SizeProblem(typeof(PROCESS_INFORMATION), 24);
            if (p == null) p = SizeProblem(typeof(SECURITY_CAPABILITIES), 24);
            if (p == null) p = SizeProblem(typeof(JOBOBJECT_BASIC_LIMIT_INFORMATION), 64);
            if (p == null) p = SizeProblem(typeof(IO_COUNTERS), 48);
            if (p == null) p = SizeProblem(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION), 144);
            if (p == null) p = SizeProblem(typeof(JOBOBJECT_BASIC_UI_RESTRICTIONS), 4);
            if (p == null) p = SizeProblem(typeof(JOBOBJECT_ASSOCIATE_COMPLETION_PORT), 16);
            return p;
        }

        private static string SizeProblem(Type t, int expected)
        {
            int actual = Marshal.SizeOf(t);
            if (actual == expected) return null;
            return "struct layout: " + t.Name + " is " + actual.ToString(System.Globalization.CultureInfo.InvariantCulture)
                + " bytes, expected " + expected.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        /// <summary>CreateFileW. The handle is inheritable only when asked.</summary>
        public static IntPtr Open(string path, uint access, uint share, uint disposition, uint flags, bool inheritable)
        {
            SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES();
            sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
            sa.lpSecurityDescriptor = IntPtr.Zero;
            sa.bInheritHandle = inheritable ? 1 : 0;
            return CreateFileW(path, access, share, ref sa, disposition, flags, IntPtr.Zero);
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode,
            ref SECURITY_ATTRIBUTES lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        public static extern uint GetFinalPathNameByHandleW(IntPtr hFile, StringBuilder lpszFilePath, uint cchFilePath, uint dwFlags);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool CloseHandle(IntPtr handle);

        [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        public static extern int CreateAppContainerProfile(string pszAppContainerName, string pszDisplayName, string pszDescription,
            IntPtr pCapabilities, uint dwCapabilityCount, out IntPtr ppSidAppContainerSid);

        [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        public static extern int DeriveAppContainerSidFromAppContainerName(string pszAppContainerName, out IntPtr ppsidAppContainerSid);

        [DllImport("advapi32.dll", ExactSpelling = true)]
        public static extern IntPtr FreeSid(IntPtr pSid);

        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

        [DllImport("advapi32.dll", EntryPoint = "GetTokenInformation", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetTokenDword(IntPtr tokenHandle, int tokenInformationClass, out uint value, uint length, out uint returnLength);

        [DllImport("advapi32.dll", EntryPoint = "GetTokenInformation", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetTokenBuffer(IntPtr tokenHandle, int tokenInformationClass, IntPtr buffer, uint length, out uint returnLength);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetJobLimits(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint length);

        [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetJobUi(IntPtr hJob, int infoClass, ref JOBOBJECT_BASIC_UI_RESTRICTIONS info, uint length);

        [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetJobPort(IntPtr hJob, int infoClass, ref JOBOBJECT_ASSOCIATE_COMPLETION_PORT info, uint length);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool IsProcessInJob(IntPtr hProcess, IntPtr hJob, [MarshalAs(UnmanagedType.Bool)] out bool result);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool TerminateJobObject(IntPtr hJob, uint exitCode);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        public static extern IntPtr CreateIoCompletionPort(IntPtr fileHandle, IntPtr existingCompletionPort, UIntPtr completionKey, uint numberOfConcurrentThreads);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetQueuedCompletionStatus(IntPtr completionPort, out uint numberOfBytes, out UIntPtr completionKey, out IntPtr overlapped, uint milliseconds);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);

        [DllImport("kernel32.dll", ExactSpelling = true)]
        public static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool CreateProcessW(string lpApplicationName, IntPtr lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
            [MarshalAs(UnmanagedType.Bool)] bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
            ref STARTUPINFOEX lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", ExactSpelling = true)]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        public static extern uint ResumeThread(IntPtr hThread);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool TerminateProcess(IntPtr hProcess, uint exitCode);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        public static extern uint WaitForSingleObject(IntPtr hHandle, uint milliseconds);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint exitCode);
    }
}
