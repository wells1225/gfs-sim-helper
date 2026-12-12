// probe-vram: available dedicated video memory per hardware GPU, combining DXGI IDXGIAdapter3::QueryVideoMemoryInfo
// (per-process local memory budget) with LUID-matched Windows "\GPU Adapter Memory(*)\Dedicated Usage" PDH counters
// (system-wide dedicated VRAM used across all processes). Runs in the launcher's own process; it starts nothing.
// Written for .NET Framework 4.8's C# 5 compiler (csc.exe /platform:x64 /warnaserror+).
// COM is called through vtable slots so no interface declarations need the full DXGI inheritance chain.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace SandboxRun
{
    public static class Vram
    {
        private const int DXGI_ERROR_NOT_FOUND = unchecked((int)0x887A0002);
        private const uint DXGI_ADAPTER_FLAG_SOFTWARE = 2;
        private const int SegmentLocal = 0;
        private const uint MaxAdapters = 32;

        private const uint ERROR_SUCCESS = 0x00000000u;
        private const uint PDH_MORE_DATA = 0x800007D2u;
        private const uint PDH_FMT_LARGE = 0x00000400u;
        public const uint PDH_CSTATUS_VALID_DATA = 0x00000000u;
        public const uint PDH_CSTATUS_NEW_DATA = 0x00000001u;
        private const uint MaxPdhBufferBytes = 16u * 1024u * 1024u;
        private const string DedicatedUsageCounterPath = "\\GPU Adapter Memory(*)\\Dedicated Usage";

        // vtable slots: IUnknown 0-2, IDXGIObject 3-6, IDXGIFactory 7-11, IDXGIFactory1::EnumAdapters1 = 12.
        private const int SlotQueryInterface = 0;
        private const int SlotRelease = 2;
        private const int SlotEnumAdapters1 = 12;
        // IDXGIAdapter 7-9, IDXGIAdapter1::GetDesc1 = 10, IDXGIAdapter2::GetDesc2 = 11,
        // IDXGIAdapter3: RegisterHardwareContentProtectionTeardownStatusEvent 12, Unregister... 13, QueryVideoMemoryInfo 14.
        private const int SlotGetDesc1 = 10;
        private const int SlotQueryVideoMemoryInfo = 14;

        private static Guid IID_IDXGIFactory1 = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        private static Guid IID_IDXGIAdapter3 = new Guid("645967a4-1392-4310-a798-8053ce3e93fd");

        private static readonly Regex AdapterMemoryInstancePattern = new Regex(
            "^luid_0x([0-9a-fA-F]{1,8})_0x([0-9a-fA-F]{1,8})_phys_([0-9]+)\\z",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        [DllImport("dxgi.dll")]
        private static extern int CreateDXGIFactory1(ref Guid riid, out IntPtr factory);

        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhOpenQueryW(string dataSource, UIntPtr userData, out IntPtr query);

        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhAddEnglishCounterW(IntPtr query, string fullCounterPath, UIntPtr userData, out IntPtr counter);

        [DllImport("pdh.dll")]
        private static extern uint PdhCollectQueryData(IntPtr query);

        [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
        private static extern uint PdhGetFormattedCounterArrayW(
            IntPtr counter,
            uint format,
            ref uint bufferSize,
            out uint itemCount,
            IntPtr itemBuffer);

        [DllImport("pdh.dll")]
        private static extern uint PdhCloseQuery(IntPtr query);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate uint ReleaseFn(IntPtr self);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int QueryInterfaceFn(IntPtr self, ref Guid riid, out IntPtr obj);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int EnumAdapters1Fn(IntPtr self, uint index, out IntPtr adapter);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int GetDesc1Fn(IntPtr self, out AdapterDesc1 desc);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int QueryVideoMemoryInfoFn(IntPtr self, uint node, int segment, out VideoMemoryInfo info);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct AdapterDesc1
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
            public uint VendorId;
            public uint DeviceId;
            public uint SubSysId;
            public uint Revision;
            public UIntPtr DedicatedVideoMemory;
            public UIntPtr DedicatedSystemMemory;
            public UIntPtr SharedSystemMemory;
            public uint LuidLow;
            public int LuidHigh;
            public uint Flags;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct VideoMemoryInfo
        {
            public ulong Budget;
            public ulong CurrentUsage;
            public ulong AvailableForReservation;
            public ulong CurrentReservation;
        }

        // Matches PDH_FMT_COUNTERVALUE for PDH_FMT_LARGE on x64 (4-byte CStatus, 4-byte padding, 8-byte LONGLONG = 16 bytes).
        [StructLayout(LayoutKind.Sequential)]
        public struct PdhFmtCounterValueLarge
        {
            public uint CStatus;
            public long LargeValue;
        }

        // Matches PDH_FMT_COUNTERVALUE_ITEM_W on x64 (8-byte LPWSTR + 16-byte PDH_FMT_COUNTERVALUE = 24 bytes).
        [StructLayout(LayoutKind.Sequential)]
        public struct PdhFmtCounterValueItemW
        {
            public IntPtr Name;
            public PdhFmtCounterValueLarge FmtValue;
        }

        public struct AdapterReading
        {
            public string Name;
            public uint VendorId;
            public ulong DedicatedBytes;
            public ulong BudgetBytes;
            public ulong ProcessUsageBytes;
            public int LuidHigh;
            public uint LuidLow;
        }

        public struct CounterSample
        {
            public string InstanceName;
            public uint Status;
            public long Value;
        }

        public sealed class CounterSnapshot
        {
            public string Error;
            public List<CounterSample> Samples;

            public static CounterSnapshot Ok(List<CounterSample> samples)
            {
                CounterSnapshot s = new CounterSnapshot();
                s.Samples = samples;
                return s;
            }

            public static CounterSnapshot Failed(string error)
            {
                CounterSnapshot s = new CounterSnapshot();
                s.Error = error;
                return s;
            }
        }

        private static T Slot<T>(IntPtr com, int slot) where T : class
        {
            IntPtr vtable = Marshal.ReadIntPtr(com);
            IntPtr fn = Marshal.ReadIntPtr(vtable, slot * IntPtr.Size);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(fn, typeof(T));
        }

        private static void Release(IntPtr com)
        {
            if (com != IntPtr.Zero) Slot<ReleaseFn>(com, SlotRelease)(com);
        }

        public static ulong MakeLuidKey(int luidHigh, uint luidLow)
        {
            return (((ulong)(uint)luidHigh) << 32) | (ulong)luidLow;
        }

        public static string FormatLuid(int luidHigh, uint luidLow)
        {
            return "0x" + ((uint)luidHigh).ToString("x8", CultureInfo.InvariantCulture)
                + "_0x" + luidLow.ToString("x8", CultureInfo.InvariantCulture);
        }

        /// <summary>
        /// Parses a Windows "\GPU Adapter Memory(*)\Dedicated Usage" instance name:
        /// "luid_0x&lt;HighPart&gt;_0x&lt;LowPart&gt;_phys_&lt;PhysicalIndex&gt;".
        /// </summary>
        public static bool TryParseAdapterMemoryInstance(string instanceName, out ulong luidKey, out int physIndex)
        {
            luidKey = 0;
            physIndex = -1;
            if (string.IsNullOrEmpty(instanceName)) return false;
            Match m = AdapterMemoryInstancePattern.Match(instanceName);
            if (!m.Success) return false;
            uint high;
            uint low;
            int phys;
            if (!uint.TryParse(m.Groups[1].Value, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out high)) return false;
            if (!uint.TryParse(m.Groups[2].Value, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out low)) return false;
            if (!int.TryParse(m.Groups[3].Value, NumberStyles.None, CultureInfo.InvariantCulture, out phys) || phys < 0) return false;
            luidKey = MakeLuidKey(unchecked((int)high), low);
            physIndex = phys;
            return true;
        }

        /// <summary>
        /// Available dedicated VRAM is bounded by both system-wide dedicated headroom
        /// (dedicatedBytes - systemDedicatedUsageBytes) and the OS per-process DXGI budget headroom
        /// (budgetBytes - processUsageBytes).
        /// </summary>
        public static ulong ComputeAvailableVramBytes(
            ulong dedicatedBytes,
            ulong budgetBytes,
            ulong processUsageBytes,
            ulong systemDedicatedUsageBytes)
        {
            ulong budgetFree = budgetBytes > processUsageBytes ? budgetBytes - processUsageBytes : 0UL;
            ulong systemFree = dedicatedBytes > systemDedicatedUsageBytes ? dedicatedBytes - systemDedicatedUsageBytes : 0UL;
            return budgetFree < systemFree ? budgetFree : systemFree;
        }

        /// <summary>
        /// Joins DXGI hardware adapters with LUID-matched system-wide Dedicated Usage counters.
        /// Any missing, invalid, or ambiguous counter for a hardware adapter returns status "unknown" so
        /// a GPU job never starts on calling-process-only usage or falls back to a different GPU.
        /// </summary>
        public static string EvaluateAdapters(IList<AdapterReading> adapters, CounterSnapshot counters)
        {
            if (adapters == null || adapters.Count == 0) return Unknown("no hardware GPU");
            if (counters == null) return Unknown("GPU Adapter Memory counter unavailable");
            if (!string.IsNullOrEmpty(counters.Error)) return Unknown(counters.Error);
            if (counters.Samples == null || counters.Samples.Count == 0) return Unknown("GPU Adapter Memory counter returned no instances");

            Dictionary<ulong, ulong> usageByLuid = new Dictionary<ulong, ulong>();
            HashSet<ulong> invalidLuids = new HashSet<ulong>();
            for (int i = 0; i < counters.Samples.Count; i++)
            {
                CounterSample sample = counters.Samples[i];
                ulong luidKey;
                int physIndex;
                if (!TryParseAdapterMemoryInstance(sample.InstanceName, out luidKey, out physIndex)) continue;
                // QueryVideoMemoryInfo queries node 0, which corresponds to phys_0.
                if (physIndex != 0) continue;
                bool statusOk = sample.Status == PDH_CSTATUS_VALID_DATA || sample.Status == PDH_CSTATUS_NEW_DATA;
                if (!statusOk || sample.Value < 0)
                {
                    invalidLuids.Add(luidKey);
                    usageByLuid.Remove(luidKey);
                    continue;
                }
                if (invalidLuids.Contains(luidKey)) continue;
                if (usageByLuid.ContainsKey(luidKey))
                {
                    invalidLuids.Add(luidKey);
                    usageByLuid.Remove(luidKey);
                    continue;
                }
                usageByLuid[luidKey] = (ulong)sample.Value;
            }

            List<string> jsonAdapters = new List<string>(adapters.Count);
            ulong maxJsonValue = (ulong)long.MaxValue;
            for (int i = 0; i < adapters.Count; i++)
            {
                AdapterReading a = adapters[i];
                ulong luidKey = MakeLuidKey(a.LuidHigh, a.LuidLow);
                string luidText = FormatLuid(a.LuidHigh, a.LuidLow);
                if (invalidLuids.Contains(luidKey))
                {
                    return Unknown("invalid GPU Adapter Memory counter for " + luidText);
                }
                ulong systemUsage;
                if (!usageByLuid.TryGetValue(luidKey, out systemUsage))
                {
                    return Unknown("missing GPU Adapter Memory counter for " + luidText);
                }
                ulong free = ComputeAvailableVramBytes(a.DedicatedBytes, a.BudgetBytes, a.ProcessUsageBytes, systemUsage);
                if (a.DedicatedBytes > maxJsonValue
                    || a.BudgetBytes > maxJsonValue
                    || systemUsage > maxJsonValue
                    || a.ProcessUsageBytes > maxJsonValue
                    || free > maxJsonValue)
                {
                    return Unknown("GPU memory reading out of range for " + luidText);
                }
                jsonAdapters.Add(new Json()
                    .Str("name", a.Name ?? "")
                    .Num("vendorId", a.VendorId)
                    .Str("luid", luidText)
                    .Num("dedicatedBytes", (long)a.DedicatedBytes)
                    .Num("budgetBytes", (long)a.BudgetBytes)
                    .Num("usageBytes", (long)systemUsage)
                    .Num("processUsageBytes", (long)a.ProcessUsageBytes)
                    .Num("freeBytes", (long)free)
                    .ToString());
            }

            return new Json().Str("status", "ok").Raw("adapters", "[" + string.Join(",", jsonAdapters.ToArray()) + "]").ToString();
        }

        /// <summary>
        /// One JSON line. status "ok" lists hardware adapters with freeBytes = min(budget - processUsage,
        /// dedicatedBytes - systemDedicatedUsage); status "unknown" (with a reason) when DXGI or PDH counters are
        /// missing, find no hardware adapter, or any adapter has incomplete/invalid telemetry.
        /// The app reads "unknown" as "not enough", so a GPU job never starts on a guess.
        /// </summary>
        public static string Probe()
        {
            IntPtr factory = IntPtr.Zero;
            try
            {
                int hr = CreateDXGIFactory1(ref IID_IDXGIFactory1, out factory);
                if (hr < 0) return Unknown("CreateDXGIFactory1 failed 0x" + hr.ToString("x8", CultureInfo.InvariantCulture));
                List<AdapterReading> adapters = new List<AdapterReading>();
                for (uint i = 0; i < MaxAdapters; i++)
                {
                    IntPtr adapter;
                    hr = Slot<EnumAdapters1Fn>(factory, SlotEnumAdapters1)(factory, i, out adapter);
                    if (hr == DXGI_ERROR_NOT_FOUND) break;
                    if (hr < 0) return Unknown("EnumAdapters1 failed 0x" + hr.ToString("x8", CultureInfo.InvariantCulture));
                    try
                    {
                        AdapterDesc1 desc;
                        hr = Slot<GetDesc1Fn>(adapter, SlotGetDesc1)(adapter, out desc);
                        if (hr < 0) return Unknown("GetDesc1 failed 0x" + hr.ToString("x8", CultureInfo.InvariantCulture));
                        if ((desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) continue;

                        IntPtr adapter3;
                        hr = Slot<QueryInterfaceFn>(adapter, SlotQueryInterface)(adapter, ref IID_IDXGIAdapter3, out adapter3);
                        if (hr < 0) return Unknown("QueryInterface IDXGIAdapter3 failed 0x" + hr.ToString("x8", CultureInfo.InvariantCulture));
                        try
                        {
                            VideoMemoryInfo info;
                            hr = Slot<QueryVideoMemoryInfoFn>(adapter3, SlotQueryVideoMemoryInfo)(adapter3, 0, SegmentLocal, out info);
                            if (hr < 0) return Unknown("QueryVideoMemoryInfo failed 0x" + hr.ToString("x8", CultureInfo.InvariantCulture));
                            AdapterReading reading = new AdapterReading();
                            reading.Name = desc.Description ?? "";
                            reading.VendorId = desc.VendorId;
                            reading.DedicatedBytes = desc.DedicatedVideoMemory.ToUInt64();
                            reading.BudgetBytes = info.Budget;
                            reading.ProcessUsageBytes = info.CurrentUsage;
                            reading.LuidHigh = desc.LuidHigh;
                            reading.LuidLow = desc.LuidLow;
                            adapters.Add(reading);
                        }
                        finally
                        {
                            Release(adapter3);
                        }
                    }
                    finally
                    {
                        Release(adapter);
                    }
                }
                if (adapters.Count == 0) return Unknown("no hardware GPU");
                CounterSnapshot counters = ReadDedicatedUsageCounters();
                return EvaluateAdapters(adapters, counters);
            }
            catch (Exception e)
            {
                return Unknown(e.GetType().Name + ": " + e.Message);
            }
            finally
            {
                Release(factory);
            }
        }

        private static CounterSnapshot ReadDedicatedUsageCounters()
        {
            int itemSize = Marshal.SizeOf(typeof(PdhFmtCounterValueItemW));
            if (itemSize != 24 || Marshal.SizeOf(typeof(PdhFmtCounterValueLarge)) != 16)
            {
                return CounterSnapshot.Failed("unexpected PDH struct layout");
            }

            IntPtr query = IntPtr.Zero;
            uint status = PdhOpenQueryW(null, UIntPtr.Zero, out query);
            if (status != ERROR_SUCCESS || query == IntPtr.Zero)
            {
                return CounterSnapshot.Failed("PdhOpenQueryW failed 0x" + status.ToString("x8", CultureInfo.InvariantCulture));
            }

            try
            {
                IntPtr counter = IntPtr.Zero;
                status = PdhAddEnglishCounterW(query, DedicatedUsageCounterPath, UIntPtr.Zero, out counter);
                if (status != ERROR_SUCCESS || counter == IntPtr.Zero)
                {
                    return CounterSnapshot.Failed("PdhAddEnglishCounterW failed 0x" + status.ToString("x8", CultureInfo.InvariantCulture));
                }

                status = PdhCollectQueryData(query);
                if (status != ERROR_SUCCESS)
                {
                    return CounterSnapshot.Failed("PdhCollectQueryData failed 0x" + status.ToString("x8", CultureInfo.InvariantCulture));
                }

                for (int attempt = 0; attempt < 3; attempt++)
                {
                    uint bufferSize = 0;
                    uint itemCount;
                    status = PdhGetFormattedCounterArrayW(counter, PDH_FMT_LARGE, ref bufferSize, out itemCount, IntPtr.Zero);
                    if (status == ERROR_SUCCESS && bufferSize == 0)
                    {
                        return CounterSnapshot.Failed("GPU Adapter Memory counter returned no instances");
                    }
                    if (status != PDH_MORE_DATA)
                    {
                        return CounterSnapshot.Failed("PdhGetFormattedCounterArrayW size failed 0x" + status.ToString("x8", CultureInfo.InvariantCulture));
                    }
                    if (bufferSize == 0 || bufferSize > MaxPdhBufferBytes)
                    {
                        return CounterSnapshot.Failed("PdhGetFormattedCounterArrayW returned unexpected buffer size");
                    }

                    IntPtr buffer = Marshal.AllocHGlobal((int)bufferSize);
                    try
                    {
                        status = PdhGetFormattedCounterArrayW(counter, PDH_FMT_LARGE, ref bufferSize, out itemCount, buffer);
                        if (status == PDH_MORE_DATA) continue;
                        if (status != ERROR_SUCCESS)
                        {
                            return CounterSnapshot.Failed("PdhGetFormattedCounterArrayW failed 0x" + status.ToString("x8", CultureInfo.InvariantCulture));
                        }
                        if ((ulong)itemCount * (ulong)itemSize > (ulong)bufferSize)
                        {
                            return CounterSnapshot.Failed("PdhGetFormattedCounterArrayW item count exceeded buffer size");
                        }

                        List<CounterSample> samples = new List<CounterSample>((int)itemCount);
                        long cursor = buffer.ToInt64();
                        for (uint i = 0; i < itemCount; i++)
                        {
                            PdhFmtCounterValueItemW item = (PdhFmtCounterValueItemW)Marshal.PtrToStructure(
                                new IntPtr(cursor), typeof(PdhFmtCounterValueItemW));
                            CounterSample sample = new CounterSample();
                            sample.InstanceName = item.Name == IntPtr.Zero ? null : Marshal.PtrToStringUni(item.Name);
                            sample.Status = item.FmtValue.CStatus;
                            sample.Value = item.FmtValue.LargeValue;
                            samples.Add(sample);
                            cursor += itemSize;
                        }
                        return CounterSnapshot.Ok(samples);
                    }
                    finally
                    {
                        Marshal.FreeHGlobal(buffer);
                    }
                }

                return CounterSnapshot.Failed("PdhGetFormattedCounterArrayW did not stabilize");
            }
            finally
            {
                if (query != IntPtr.Zero) PdhCloseQuery(query);
            }
        }

        private static string Unknown(string reason)
        {
            return new Json().Str("status", "unknown").Str("reason", reason).ToString();
        }
    }
}
