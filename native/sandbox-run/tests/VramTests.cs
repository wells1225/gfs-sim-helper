// Unit tests for Vram.cs telemetry calculation, LUID matching, and fail-closed counter handling.
// Compiled on Windows with .NET Framework 4.8's csc.exe (/platform:x64 /warnaserror+ /main:SandboxRun.VramTests)
// via native/sandbox-run/tests/vram-tests.ps1. Pure C# 5 (no string interpolation, no ?., no out var).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;

namespace SandboxRun
{
    public static class VramTests
    {
        private const ulong MiB = 1024UL * 1024UL;
        private const ulong GiB = 1024UL * 1024UL * 1024UL;
        private const uint VendorNvidia = 0x10de;
        private const uint VendorAmd = 0x1002;
        private const uint PdhCstatusInvalidData = 0xC0000BBCu;

        private static int failures = 0;

        public static int Main()
        {
            Run("PdhStructLayoutsMatchX64", TestPdhStructLayoutsMatchX64);
            Run("ParsesAndRejectsInstanceNames", TestParsesAndRejectsInstanceNames);
            Run("Busy5070TiReportsRealAvailableVram", TestBusy5070TiReportsRealAvailableVram);
            Run("IdleGpuRespectsPerProcessDxgiBudget", TestIdleGpuRespectsPerProcessDxgiBudget);
            Run("ClampsOvercommittedUsageToZero", TestClampsOvercommittedUsageToZero);
            Run("MatchesMultiGpuByExactLuid", TestMatchesMultiGpuByExactLuid);
            Run("HighBitLuidMatchesWithoutSignExtension", TestHighBitLuidMatchesWithoutSignExtension);
            Run("MissingOrIncompleteCountersReturnUnknown", TestMissingOrIncompleteCountersReturnUnknown);
            Run("AcceptsNewDataStatus", TestAcceptsNewDataStatus);

            if (failures > 0)
            {
                Console.Error.WriteLine("VRAM TESTS FAILED: " + failures.ToString(CultureInfo.InvariantCulture) + " failure(s)");
                return 1;
            }
            Console.WriteLine("VRAM TESTS PASSED");
            return 0;
        }

        private static void Run(string name, Action test)
        {
            try
            {
                test();
                Console.WriteLine("PASS: " + name);
            }
            catch (Exception e)
            {
                failures++;
                Console.Error.WriteLine("FAIL: " + name + ": " + e.Message);
            }
        }

        private static void Assert(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        private static void AssertEqual(ulong expected, ulong actual, string label)
        {
            if (expected != actual)
            {
                throw new Exception(label + ": expected " + expected.ToString(CultureInfo.InvariantCulture)
                    + ", got " + actual.ToString(CultureInfo.InvariantCulture));
            }
        }

        private static void AssertContains(string haystack, string needle, string label)
        {
            if (haystack == null || haystack.IndexOf(needle, StringComparison.Ordinal) < 0)
            {
                throw new Exception(label + ": expected " + needle + " in " + (haystack ?? "<null>"));
            }
        }

        private static Vram.AdapterReading MakeAdapter(
            string name,
            uint vendorId,
            ulong dedicatedBytes,
            ulong budgetBytes,
            ulong processUsageBytes,
            int luidHigh,
            uint luidLow)
        {
            Vram.AdapterReading a = new Vram.AdapterReading();
            a.Name = name;
            a.VendorId = vendorId;
            a.DedicatedBytes = dedicatedBytes;
            a.BudgetBytes = budgetBytes;
            a.ProcessUsageBytes = processUsageBytes;
            a.LuidHigh = luidHigh;
            a.LuidLow = luidLow;
            return a;
        }

        private static Vram.CounterSample MakeSample(string instanceName, uint status, long value)
        {
            Vram.CounterSample s = new Vram.CounterSample();
            s.InstanceName = instanceName;
            s.Status = status;
            s.Value = value;
            return s;
        }

        private static void TestPdhStructLayoutsMatchX64()
        {
            Assert(Marshal.SizeOf(typeof(Vram.PdhFmtCounterValueLarge)) == 16, "PdhFmtCounterValueLarge size must be 16 on x64");
            Assert(Marshal.SizeOf(typeof(Vram.PdhFmtCounterValueItemW)) == 24, "PdhFmtCounterValueItemW size must be 24 on x64");
            Assert(Marshal.OffsetOf(typeof(Vram.PdhFmtCounterValueLarge), "LargeValue").ToInt32() == 8, "LargeValue offset must be 8");
            Assert(Marshal.OffsetOf(typeof(Vram.PdhFmtCounterValueItemW), "FmtValue").ToInt32() == 8, "FmtValue offset must be 8");
        }

        private static void TestParsesAndRejectsInstanceNames()
        {
            ulong luidKey;
            int phys;
            Assert(Vram.TryParseAdapterMemoryInstance("luid_0x00000000_0x00013245_phys_0", out luidKey, out phys), "valid standard instance");
            AssertEqual(Vram.MakeLuidKey(0, 0x00013245u), luidKey, "standard luid");
            Assert(phys == 0, "standard phys");

            Assert(Vram.TryParseAdapterMemoryInstance("LUID_0X80000001_0XABCDEF09_PHYS_1", out luidKey, out phys), "valid uppercase high-bit instance");
            AssertEqual(Vram.MakeLuidKey(unchecked((int)0x80000001u), 0xabcdef09u), luidKey, "high-bit luid");
            Assert(phys == 1, "phys 1");

            string[] bad = new string[]
            {
                null,
                "",
                "_Total",
                "pid_1234_luid_0x00000000_0x00013245_phys_0",
                "luid_0x00000000_0x00013245_phys_0_part_0",
                "luid_0x00000000_0x00013245",
                "luid_0x100000000_0x00013245_phys_0",
                "luid_0x00000000_0x00013245_phys_-1",
                "luid_0x00000000_0x00013245_phys_0#1",
                "luid_0x00000000_0x00013245_phys_0\n"
            };
            for (int i = 0; i < bad.Length; i++)
            {
                Assert(!Vram.TryParseAdapterMemoryInstance(bad[i], out luidKey, out phys), "must reject " + (bad[i] ?? "<null>"));
            }
        }

        private static void TestBusy5070TiReportsRealAvailableVram()
        {
            // Regression for Tylers_PC RTX 5070 Ti: 14,028 MiB held by Python (+ ~1,607 MiB desktop/driver = 15,635 MiB),
            // leaving ~668 MiB free while DXGI per-process budget minus calling-process usage (0) reported ~14.5 GiB.
            ulong dedicated = 16303UL * MiB;
            ulong budget = 14848UL * MiB;
            ulong systemUsed = 15635UL * MiB;
            ulong expectedFree = 668UL * MiB;

            AssertEqual(expectedFree, Vram.ComputeAvailableVramBytes(dedicated, budget, 0UL, systemUsed), "5070 Ti free bytes");
            Assert(expectedFree < 4UL * GiB, "668 MiB must block 4 GiB render");

            List<Vram.AdapterReading> adapters = new List<Vram.AdapterReading>();
            adapters.Add(MakeAdapter("NVIDIA GeForce RTX 5070 Ti", VendorNvidia, dedicated, budget, 0UL, 0, 0x00013245u));
            List<Vram.CounterSample> samples = new List<Vram.CounterSample>();
            samples.Add(MakeSample("luid_0x00000000_0x00013245_phys_0", Vram.PDH_CSTATUS_VALID_DATA, (long)systemUsed));

            string json = Vram.EvaluateAdapters(adapters, Vram.CounterSnapshot.Ok(samples));
            AssertContains(json, "\"status\":\"ok\"", "busy 5070 Ti status");
            AssertContains(json, "\"usageBytes\":" + systemUsed.ToString(CultureInfo.InvariantCulture), "busy 5070 Ti usageBytes");
            AssertContains(json, "\"processUsageBytes\":0", "busy 5070 Ti processUsageBytes");
            AssertContains(json, "\"freeBytes\":" + expectedFree.ToString(CultureInfo.InvariantCulture), "busy 5070 Ti freeBytes");
        }

        private static void TestIdleGpuRespectsPerProcessDxgiBudget()
        {
            // Idle RTX 5070 Ti: 15,803 MiB physically unused, but DXGI per-process budget is 14,848 MiB.
            ulong dedicated = 16303UL * MiB;
            ulong budget = 14848UL * MiB;
            ulong systemUsed = 500UL * MiB;
            AssertEqual(budget, Vram.ComputeAvailableVramBytes(dedicated, budget, 0UL, systemUsed), "respects DXGI budget");

            // Tight per-process budget with calling-process usage: budget - processUsage (4 GiB) < dedicated - systemUsed (14 GiB).
            AssertEqual(4UL * GiB, Vram.ComputeAvailableVramBytes(16UL * GiB, 6UL * GiB, 2UL * GiB, 2UL * GiB), "respects budget minus process usage");
        }

        private static void TestClampsOvercommittedUsageToZero()
        {
            AssertEqual(0UL, Vram.ComputeAvailableVramBytes(8UL * GiB, 7UL * GiB, 0UL, 9UL * GiB), "system overcommit clamps to 0");
            AssertEqual(0UL, Vram.ComputeAvailableVramBytes(8UL * GiB, 4UL * GiB, 5UL * GiB, 1UL * GiB), "process overbudget clamps to 0");
        }

        private static void TestMatchesMultiGpuByExactLuid()
        {
            List<Vram.AdapterReading> adapters = new List<Vram.AdapterReading>();
            adapters.Add(MakeAdapter("AMD Radeon(TM) Graphics", VendorAmd, 512UL * MiB, 16000UL * MiB, 0UL, 0, 0x00013890u));
            adapters.Add(MakeAdapter("NVIDIA GeForce RTX 5070 Ti", VendorNvidia, 16303UL * MiB, 14848UL * MiB, 0UL, 0, 0x00013245u));

            List<Vram.CounterSample> samples = new List<Vram.CounterSample>();
            // Deliberately out of DXGI order, with extra phys_1 and an invalid software-adapter LUID.
            samples.Add(MakeSample("luid_0x00000000_0x00013245_phys_0", Vram.PDH_CSTATUS_VALID_DATA, (long)(15635UL * MiB)));
            samples.Add(MakeSample("luid_0x00000000_0x00013245_phys_1", Vram.PDH_CSTATUS_VALID_DATA, 0L));
            samples.Add(MakeSample("luid_0x00000000_0x00019999_phys_0", PdhCstatusInvalidData, -1L));
            samples.Add(MakeSample("luid_0x00000000_0x00013890_phys_0", Vram.PDH_CSTATUS_VALID_DATA, (long)(120UL * MiB)));

            string json = Vram.EvaluateAdapters(adapters, Vram.CounterSnapshot.Ok(samples));
            AssertContains(json, "\"status\":\"ok\"", "multi-GPU status");
            AssertContains(json, "\"luid\":\"0x00000000_0x00013890\",\"dedicatedBytes\":" + (512UL * MiB).ToString(CultureInfo.InvariantCulture)
                + ",\"budgetBytes\":" + (16000UL * MiB).ToString(CultureInfo.InvariantCulture)
                + ",\"usageBytes\":" + (120UL * MiB).ToString(CultureInfo.InvariantCulture)
                + ",\"processUsageBytes\":0,\"freeBytes\":" + (392UL * MiB).ToString(CultureInfo.InvariantCulture), "AMD matched to AMD LUID");
            AssertContains(json, "\"luid\":\"0x00000000_0x00013245\",\"dedicatedBytes\":" + (16303UL * MiB).ToString(CultureInfo.InvariantCulture)
                + ",\"budgetBytes\":" + (14848UL * MiB).ToString(CultureInfo.InvariantCulture)
                + ",\"usageBytes\":" + (15635UL * MiB).ToString(CultureInfo.InvariantCulture)
                + ",\"processUsageBytes\":0,\"freeBytes\":" + (668UL * MiB).ToString(CultureInfo.InvariantCulture), "RTX matched to RTX LUID");
        }

        private static void TestHighBitLuidMatchesWithoutSignExtension()
        {
            int high = unchecked((int)0x80000001u);
            uint low = 0x0002468au;
            List<Vram.AdapterReading> adapters = new List<Vram.AdapterReading>();
            adapters.Add(MakeAdapter("GPU", VendorNvidia, 10UL * GiB, 9UL * GiB, 0UL, high, low));
            List<Vram.CounterSample> samples = new List<Vram.CounterSample>();
            samples.Add(MakeSample("luid_0x80000001_0x0002468a_phys_0", Vram.PDH_CSTATUS_VALID_DATA, (long)(3UL * GiB)));

            string json = Vram.EvaluateAdapters(adapters, Vram.CounterSnapshot.Ok(samples));
            AssertContains(json, "\"status\":\"ok\"", "high-bit LUID status");
            AssertContains(json, "\"luid\":\"0x80000001_0x0002468a\"", "high-bit LUID format");
            AssertContains(json, "\"freeBytes\":" + (7UL * GiB).ToString(CultureInfo.InvariantCulture), "high-bit LUID freeBytes");
        }

        private static void TestMissingOrIncompleteCountersReturnUnknown()
        {
            List<Vram.AdapterReading> twoGpus = new List<Vram.AdapterReading>();
            twoGpus.Add(MakeAdapter("AMD iGPU", VendorAmd, 512UL * MiB, 16000UL * MiB, 0UL, 0, 0x100u));
            twoGpus.Add(MakeAdapter("RTX 5070 Ti", VendorNvidia, 16UL * GiB, 14UL * GiB, 0UL, 0, 0x200u));

            // Null snapshot, PDH error, empty samples.
            AssertContains(Vram.EvaluateAdapters(twoGpus, null), "\"status\":\"unknown\"", "null snapshot");
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Failed("pdh disabled")), "\"status\":\"unknown\"", "error snapshot");
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Ok(new List<Vram.CounterSample>())), "\"status\":\"unknown\"", "empty snapshot");

            // Missing RTX counter when AMD counter exists -> must be unknown, never drop RTX and report AMD.
            List<Vram.CounterSample> onlyAmd = new List<Vram.CounterSample>();
            onlyAmd.Add(MakeSample("luid_0x00000000_0x00000100_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 0L));
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Ok(onlyAmd)), "\"status\":\"unknown\"", "missing RTX counter");

            // Invalid CStatus on RTX.
            List<Vram.CounterSample> badStatus = new List<Vram.CounterSample>();
            badStatus.Add(MakeSample("luid_0x00000000_0x00000100_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 0L));
            badStatus.Add(MakeSample("luid_0x00000000_0x00000200_phys_0", PdhCstatusInvalidData, 0L));
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Ok(badStatus)), "\"status\":\"unknown\"", "invalid CStatus");

            // Negative counter value on RTX.
            List<Vram.CounterSample> negative = new List<Vram.CounterSample>();
            negative.Add(MakeSample("luid_0x00000000_0x00000100_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 0L));
            negative.Add(MakeSample("luid_0x00000000_0x00000200_phys_0", Vram.PDH_CSTATUS_VALID_DATA, -100L));
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Ok(negative)), "\"status\":\"unknown\"", "negative counter value");

            // Duplicate phys_0 for RTX -> ambiguous, must fail closed.
            List<Vram.CounterSample> duplicate = new List<Vram.CounterSample>();
            duplicate.Add(MakeSample("luid_0x00000000_0x00000100_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 0L));
            duplicate.Add(MakeSample("luid_0x00000000_0x00000200_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 100L));
            duplicate.Add(MakeSample("luid_0x00000000_0x00000200_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 200L));
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Ok(duplicate)), "\"status\":\"unknown\"", "duplicate phys_0");

            // Only phys_1 present for RTX (phys_0 missing) -> must fail closed.
            List<Vram.CounterSample> onlyPhys1 = new List<Vram.CounterSample>();
            onlyPhys1.Add(MakeSample("luid_0x00000000_0x00000100_phys_0", Vram.PDH_CSTATUS_VALID_DATA, 0L));
            onlyPhys1.Add(MakeSample("luid_0x00000000_0x00000200_phys_1", Vram.PDH_CSTATUS_VALID_DATA, 100L));
            AssertContains(Vram.EvaluateAdapters(twoGpus, Vram.CounterSnapshot.Ok(onlyPhys1)), "\"status\":\"unknown\"", "only phys_1");
        }

        private static void TestAcceptsNewDataStatus()
        {
            List<Vram.AdapterReading> adapters = new List<Vram.AdapterReading>();
            adapters.Add(MakeAdapter("GPU", VendorNvidia, 12UL * GiB, 11UL * GiB, 0UL, 0, 0x42u));
            List<Vram.CounterSample> samples = new List<Vram.CounterSample>();
            samples.Add(MakeSample("luid_0x00000000_0x00000042_phys_0", Vram.PDH_CSTATUS_NEW_DATA, (long)(5UL * GiB)));

            string json = Vram.EvaluateAdapters(adapters, Vram.CounterSnapshot.Ok(samples));
            AssertContains(json, "\"status\":\"ok\"", "NEW_DATA status");
            AssertContains(json, "\"freeBytes\":" + (7UL * GiB).ToString(CultureInfo.InvariantCulture), "NEW_DATA freeBytes");
        }
    }
}
