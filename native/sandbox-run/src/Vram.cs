// probe-vram: free video memory per GPU through DXGI IDXGIAdapter3::QueryVideoMemoryInfo
// (ownership.md, "Free VRAM"). Runs in the launcher's own process; it starts nothing.
// COM is called through vtable slots so no interface declarations need the full DXGI inheritance chain.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace SandboxRun
{
    public static class Vram
    {
        private const int DXGI_ERROR_NOT_FOUND = unchecked((int)0x887A0002);
        private const uint DXGI_ADAPTER_FLAG_SOFTWARE = 2;
        private const int SegmentLocal = 0;

        // vtable slots: IUnknown 0-2, IDXGIObject 3-6, IDXGIFactory 7-11, IDXGIFactory1::EnumAdapters1 = 12.
        private const int SlotRelease = 2;
        private const int SlotQueryInterface = 0;
        private const int SlotEnumAdapters1 = 12;
        // IDXGIAdapter 7-9, IDXGIAdapter1::GetDesc1 = 10, IDXGIAdapter2::GetDesc2 = 11,
        // IDXGIAdapter3: RegisterHardwareContentProtectionTeardownStatusEvent 12, Unregister... 13, QueryVideoMemoryInfo 14.
        private const int SlotGetDesc1 = 10;
        private const int SlotQueryVideoMemoryInfo = 14;

        private static Guid IID_IDXGIFactory1 = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        private static Guid IID_IDXGIAdapter3 = new Guid("645967a4-1392-4310-a798-8053ce3e93fd");

        [DllImport("dxgi.dll")]
        private static extern int CreateDXGIFactory1(ref Guid riid, out IntPtr factory);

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

        /// <summary>
        /// One JSON line. status "ok" lists hardware adapters with freeBytes = budget - usage of local memory;
        /// status "unknown" (with a reason) when DXGI is missing, finds no hardware adapter, or any call fails.
        /// The app reads "unknown" as "not enough", so a GPU job never starts on a guess.
        /// </summary>
        public static string Probe()
        {
            IntPtr factory = IntPtr.Zero;
            try
            {
                int hr = CreateDXGIFactory1(ref IID_IDXGIFactory1, out factory);
                if (hr < 0) return Unknown("CreateDXGIFactory1 failed 0x" + hr.ToString("x8"));
                List<string> adapters = new List<string>();
                for (uint i = 0; i < 16; i++)
                {
                    IntPtr adapter;
                    hr = Slot<EnumAdapters1Fn>(factory, SlotEnumAdapters1)(factory, i, out adapter);
                    if (hr == DXGI_ERROR_NOT_FOUND) break;
                    if (hr < 0) return Unknown("EnumAdapters1 failed 0x" + hr.ToString("x8"));
                    try
                    {
                        string line = Describe(adapter);
                        if (line != null) adapters.Add(line);
                    }
                    finally
                    {
                        Release(adapter);
                    }
                }
                if (adapters.Count == 0) return Unknown("no hardware GPU");
                return new Json().Str("status", "ok").Raw("adapters", "[" + string.Join(",", adapters.ToArray()) + "]").ToString();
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

        private static string Describe(IntPtr adapter)
        {
            AdapterDesc1 desc;
            if (Slot<GetDesc1Fn>(adapter, SlotGetDesc1)(adapter, out desc) < 0) return null;
            if ((desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0) return null;
            IntPtr adapter3;
            if (Slot<QueryInterfaceFn>(adapter, SlotQueryInterface)(adapter, ref IID_IDXGIAdapter3, out adapter3) < 0) return null;
            try
            {
                VideoMemoryInfo info;
                if (Slot<QueryVideoMemoryInfoFn>(adapter3, SlotQueryVideoMemoryInfo)(adapter3, 0, SegmentLocal, out info) < 0) return null;
                ulong free = info.Budget > info.CurrentUsage ? info.Budget - info.CurrentUsage : 0;
                return new Json()
                    .Str("name", desc.Description ?? "")
                    .Num("vendorId", desc.VendorId)
                    .Num("dedicatedBytes", (long)desc.DedicatedVideoMemory.ToUInt64())
                    .Num("budgetBytes", (long)info.Budget)
                    .Num("usageBytes", (long)info.CurrentUsage)
                    .Num("freeBytes", (long)free)
                    .ToString();
            }
            finally
            {
                Release(adapter3);
            }
        }

        private static string Unknown(string reason)
        {
            return new Json().Str("status", "unknown").Str("reason", reason).ToString();
        }
    }
}
