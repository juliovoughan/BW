// Technical prerequisite for 17.5: a diagnostic-only D3D11/DXGI helper process.
// C# 5 (in-box .NET Framework csc.exe), x64. No third-party code.
//
// Unmanaged interop, complete list:
//   - one export: d3d11.dll!D3D11CreateDevice, loaded from System32 only;
//   - COM methods called through their vtable slot (the number passed to Method),
//     in the declaration order of d3d11.h and dxgi1_4.h;
//   - Marshal.Copy to and from mapped staging buffers, never beyond the buffer size;
//   - every COM pointer obtained here is released here.
//
// Protocol: one request line on stdin, one JSON line on stdout.
//   describe | budget | transfer <base64> | boxcount <base64>   (17.5 experiment, see BoxCount)
//   cput <hex key> <base64> | cget <hex key> | cdel <hex key> | cclear | cstat   (17.5 page cache, see CachePut)
//   caps | boxpool <base64> | trim   (offload controller: capabilities, retained box-count buffers, see BoxPool)
// Optional argument: process lifetime in ms (1000..1800000, default 60000), the self-kill watchdog.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class GpuHelper
{
    private const int FenceTimeoutMs = 2000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct AdapterDesc1
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
        public uint VendorId, DeviceId, SubSysId, Revision;
        public UIntPtr DedicatedVideoMemory, DedicatedSystemMemory, SharedSystemMemory;
        public uint LuidLow;
        public int LuidHigh;
        public uint Flags;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct VideoMemoryInfo
    {
        public ulong Budget, CurrentUsage, AvailableForReservation, CurrentReservation;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BufferDesc
    {
        public uint ByteWidth, Usage, BindFlags, CpuAccessFlags, MiscFlags, StructureByteStride;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct QueryDesc { public int Query; public uint MiscFlags; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Mapped { public IntPtr Data; public uint RowPitch, DepthPitch; }

    // D3D11_SUBRESOURCE_DATA: pSysMem, SysMemPitch, SysMemSlicePitch.
    [StructLayout(LayoutKind.Sequential)]
    private struct SubresourceData { public IntPtr Memory; public uint Pitch, SlicePitch; }

    // D3D11_SHADER_RESOURCE_VIEW_DESC: Format, ViewDimension, then a union whose largest member is four UINTs.
    // For a buffer view the first two are FirstElement and NumElements.
    [StructLayout(LayoutKind.Sequential)]
    private struct ShaderViewDesc { public int Format, Dimension; public uint FirstElement, NumElements, Spare0, Spare1; }

    // D3D11_UNORDERED_ACCESS_VIEW_DESC: Format, ViewDimension, then a union; buffer: FirstElement, NumElements, Flags.
    [StructLayout(LayoutKind.Sequential)]
    private struct UnorderedViewDesc { public int Format, Dimension; public uint FirstElement, NumElements, Flags, Spare; }

    // d3dcompiler_47.dll, System32 only. Signature from d3dcompiler.h:
    // HRESULT D3DCompile(LPCVOID pSrcData, SIZE_T SrcDataSize, LPCSTR pSourceName, const D3D_SHADER_MACRO* pDefines,
    //   ID3DInclude* pInclude, LPCSTR pEntrypoint, LPCSTR pTarget, UINT Flags1, UINT Flags2,
    //   ID3DBlob** ppCode, ID3DBlob** ppErrorMsgs)
    [DllImport("d3dcompiler_47.dll", CallingConvention = CallingConvention.StdCall)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int D3DCompile(byte[] source, UIntPtr sourceSize,
        [MarshalAs(UnmanagedType.LPStr)] string sourceName, IntPtr defines, IntPtr include,
        [MarshalAs(UnmanagedType.LPStr)] string entryPoint, [MarshalAs(UnmanagedType.LPStr)] string target,
        uint flags1, uint flags2, out IntPtr code, out IntPtr errors);

    [DllImport("d3d11.dll", CallingConvention = CallingConvention.StdCall)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags,
        int[] featureLevels, uint levelCount, uint sdkVersion,
        out IntPtr device, out int featureLevel, out IntPtr context);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetAdapterFn(IntPtr self, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDesc1Fn(IntPtr self, out AdapterDesc1 desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int QueryMemoryFn(IntPtr self, uint node, int segment, out VideoMemoryInfo info);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CheckFeatureFn(IntPtr self, int feature, [In, Out] int[] data, uint size);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateBufferFn(IntPtr self, ref BufferDesc desc, IntPtr initial, out IntPtr buffer);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateQueryFn(IntPtr self, ref QueryDesc desc, out IntPtr query);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int RemovedReasonFn(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int MapFn(IntPtr self, IntPtr resource, uint sub, int type, uint flags, out Mapped mapped);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void UnmapFn(IntPtr self, IntPtr resource, uint sub);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void EndFn(IntPtr self, IntPtr query);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDataFn(IntPtr self, IntPtr query, out int data, uint size, uint flags);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void CopyResourceFn(IntPtr self, IntPtr destination, IntPtr source);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void FlushFn(IntPtr self);
    // Slots below are the official vtable slots confirmed against the generated d3d11.h / d3dcommon.h.
    // ID3D11Device: CreateBuffer 3, CreateShaderResourceView 7, CreateUnorderedAccessView 8, CreateComputeShader 18.
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateBufferDataFn(IntPtr self, ref BufferDesc desc, ref SubresourceData initial, out IntPtr buffer);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateShaderViewFn(IntPtr self, IntPtr resource, ref ShaderViewDesc desc, out IntPtr view);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateUnorderedViewFn(IntPtr self, IntPtr resource, ref UnorderedViewDesc desc, out IntPtr view);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateComputeShaderFn(IntPtr self, IntPtr bytecode, UIntPtr length, IntPtr linkage, out IntPtr shader);
    // ID3D11DeviceContext: Dispatch 41, CSSetShaderResources 67, CSSetUnorderedAccessViews 68, CSSetShader 69,
    // CSSetConstantBuffers 71.
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void DispatchFn(IntPtr self, uint x, uint y, uint z);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void SetViewsFn(IntPtr self, uint start, uint count, IntPtr[] views);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void SetUnorderedViewsFn(IntPtr self, uint start, uint count, IntPtr[] views, uint[] initialCounts);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void SetShaderFn(IntPtr self, IntPtr shader, IntPtr classInstances, uint classCount);
    // ID3DBlob (ID3D10Blob): IUnknown 0..2, GetBufferPointer 3, GetBufferSize 4.
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate IntPtr BlobPointerFn(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate UIntPtr BlobSizeFn(IntPtr self);
    // Offload controller. ID3D11DeviceContext: Begin 27 (same shape as End), UpdateSubresource 48, ClearState 110 (same
    // shape as Flush). IDXGIDevice: SetGPUThreadPriority 10. `box` points to a D3D11_BOX; a null one means everything.
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate void UpdateSubresourceFn(IntPtr self, IntPtr resource, uint sub, IntPtr box, IntPtr data,
        uint rowPitch, uint depthPitch);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int SetThreadPriorityFn(IntPtr self, int priority);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetTimestampFn(IntPtr self, IntPtr query, out ulong data, uint size, uint flags);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDisjointFn(IntPtr self, IntPtr query, out DisjointData data, uint size, uint flags);

    // D3D11_QUERY_DATA_TIMESTAMP_DISJOINT: UINT64 Frequency, BOOL Disjoint; 16 bytes with its tail padding.
    [StructLayout(LayoutKind.Sequential, Size = 16)]
    private struct DisjointData { public ulong Frequency; public int Disjoint; }

    private static IntPtr device, context, adapter3;
    private static string adapterId = "";
    private static string kind = "unknown";
    // What Open learned, for `caps` only. -1 = not observed.
    private static long vendorId = -1;
    private static int unifiedMemory = -1;

    private static T Method<T>(IntPtr instance, int slot) where T : class
    {
        IntPtr table = Marshal.ReadIntPtr(instance);
        IntPtr entry = Marshal.ReadIntPtr(table, slot * IntPtr.Size);
        return (T)(object)Marshal.GetDelegateForFunctionPointer(entry, typeof(T));
    }

    private static void Check(int hr, string call)
    {
        if (hr < 0) throw new InvalidOperationException(call + " failed 0x" + hr.ToString("x8"));
    }

    private static void Release(IntPtr pointer)
    {
        if (pointer != IntPtr.Zero) Marshal.Release(pointer);
    }

    private static bool Query(int segment, out VideoMemoryInfo info)
    {
        info = new VideoMemoryInfo();
        // IDXGIAdapter3::QueryVideoMemoryInfo, node 0. Segment 0 local, 1 non-local.
        return adapter3 != IntPtr.Zero && Method<QueryMemoryFn>(adapter3, 14)(adapter3, 0, segment, out info) >= 0;
    }

    /// Creates the device once, on a hardware driver only. No WARP or reference fallback.
    private static bool Open()
    {
        if (device != IntPtr.Zero) return true;
        int level;
        // D3D_DRIVER_TYPE_HARDWARE = 1, feature level 11_0, D3D11_SDK_VERSION = 7.
        if (D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0, new[] { 0xb000 }, 1, 7,
            out device, out level, out context) < 0)
        {
            device = IntPtr.Zero;
            return false;
        }

        // The adapter is the one this device was created on: IDXGIDevice::GetAdapter.
        Guid dxgiDeviceId = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        Guid adapter3Id = new Guid("645967a4-1392-4310-a798-8053ce3e93fd");
        IntPtr dxgiDevice = IntPtr.Zero, adapter = IntPtr.Zero;
        AdapterDesc1 desc;
        try
        {
            Check(Marshal.QueryInterface(device, ref dxgiDeviceId, out dxgiDevice), "QueryInterface IDXGIDevice");
            Check(Method<GetAdapterFn>(dxgiDevice, 7)(dxgiDevice, out adapter), "GetAdapter");
            if (Marshal.QueryInterface(adapter, ref adapter3Id, out adapter3) < 0) adapter3 = IntPtr.Zero;
            // IDXGIAdapter1::GetDesc1. Every IDXGIAdapter3 has it; without one we stay unknown.
            if (adapter3 == IntPtr.Zero) return true;
            Check(Method<GetDesc1Fn>(adapter3, 10)(adapter3, out desc), "GetDesc1");
        }
        finally
        {
            Release(adapter);
            Release(dxgiDevice);
        }
        adapterId = string.Format(CultureInfo.InvariantCulture, "luid={0:x8}{1:x8};ven={2:x4};dev={3:x4}",
            desc.LuidHigh, desc.LuidLow, desc.VendorId, desc.DeviceId);

        // D3D11_FEATURE_D3D11_OPTIONS2 = 14: eight 32-bit fields, the last is UnifiedMemoryArchitecture.
        int[] options = new int[8];
        bool known = Method<CheckFeatureFn>(device, 33)(device, 14, options, 32) >= 0;
        vendorId = desc.VendorId;
        if (known) unifiedMemory = options[7] != 0 ? 1 : 0;
        VideoMemoryInfo nonLocal;
        // Microsoft vendor id covers the Basic Render Driver and virtual adapters; 2 = software flag.
        if ((desc.Flags & 2) != 0 || desc.VendorId == 0x1414) kind = "software";
        else if ((desc.Flags & 1) != 0 || !known) kind = "unknown";
        else if (options[7] != 0) kind = "integrated";
        // A second, fail-closed check: a discrete adapter also exposes a non-local segment.
        else kind = Query(1, out nonLocal) && nonLocal.Budget > 0 ? "discrete" : "unknown";
        return true;
    }

    private static string Describe()
    {
        if (!Open()) return "null";
        // Prove the completion primitive exists before claiming it.
        IntPtr query = EventQuery();
        Release(query);
        // D3D11 guarantees resources of at least 128 MiB.
        return "{\"api\":\"d3d11\",\"kind\":\"" + kind + "\",\"adapterId\":\"" + adapterId
            + "\",\"maxBufferBytes\":134217728,\"upload\":true,\"readback\":true,\"completion\":true}";
    }

    private static string Budget()
    {
        VideoMemoryInfo info;
        if (!Open() || !Query(0, out info)) return "null";
        return string.Format(CultureInfo.InvariantCulture,
            "{{\"adapterId\":\"{0}\",\"processId\":{1},\"segment\":\"local\",\"budgetBytes\":{2},\"currentUsageBytes\":{3}}}",
            adapterId, Process.GetCurrentProcess().Id, info.Budget, info.CurrentUsage);
    }

    private static IntPtr EventQuery()
    {
        QueryDesc desc = new QueryDesc(); // D3D11_QUERY_EVENT = 0
        IntPtr query;
        Check(Method<CreateQueryFn>(device, 24)(device, ref desc, out query), "CreateQuery");
        return query;
    }

    private static IntPtr Buffer(int bytes, uint usage, uint bind, uint cpuAccess)
    {
        BufferDesc desc = new BufferDesc();
        desc.ByteWidth = (uint)bytes;
        desc.Usage = usage;
        desc.BindFlags = bind;
        desc.CpuAccessFlags = cpuAccess;
        IntPtr buffer;
        Check(Method<CreateBufferFn>(device, 3)(device, ref desc, IntPtr.Zero, out buffer), "CreateBuffer");
        return buffer;
    }

    /// Bounded poll of an event query. False means completion was not confirmed in time.
    private static bool Wait(IntPtr query)
    {
        GetDataFn getData = Method<GetDataFn>(context, 29);
        Stopwatch limit = Stopwatch.StartNew();
        do
        {
            int done;
            int hr = getData(context, query, out done, 4, 0);
            Check(hr, "GetData");
            if (hr == 0 && done != 0) return true;
            Thread.Yield();
        } while (limit.ElapsedMilliseconds < FenceTimeoutMs);
        return false;
    }

    /// Stopwatch ticks as milliseconds, in JSON number form.
    private static string Number(long ticks)
    {
        return (ticks * 1000.0 / Stopwatch.Frequency).ToString("R", CultureInfo.InvariantCulture);
    }

    private static string Transfer(byte[] input)
    {
        int bytes = input.Length;
        // The same three profiles as gpuBaselinePlan.bufferBytes.
        if (bytes != 65536 && bytes != 1048576 && bytes != 4194304) throw new InvalidOperationException("size");
        if (!Open() || kind != "discrete") throw new InvalidOperationException("adapter not eligible");

        byte[] output = new byte[bytes];
        IntPtr upload = IntPtr.Zero, local = IntPtr.Zero, readback = IntPtr.Zero;
        IntPtr uploaded = IntPtr.Zero, copiedBack = IntPtr.Zero;
        try
        {
            MapFn map = Method<MapFn>(context, 14);
            UnmapFn unmap = Method<UnmapFn>(context, 15);
            EndFn end = Method<EndFn>(context, 28);
            CopyResourceFn copy = Method<CopyResourceFn>(context, 47);
            FlushFn flush = Method<FlushFn>(context, 111);

            long start = Stopwatch.GetTimestamp();
            upload = Buffer(bytes, 3, 0, 0x10000);   // STAGING, CPU write
            local = Buffer(bytes, 0, 1, 0);          // DEFAULT, vertex bind, no CPU access
            readback = Buffer(bytes, 3, 0, 0x20000); // STAGING, CPU read
            uploaded = EventQuery();
            copiedBack = EventQuery();

            long uploadStart = Stopwatch.GetTimestamp();
            Mapped mapped;
            Check(map(context, upload, 0, 2, 0, out mapped), "Map write");
            Marshal.Copy(input, 0, mapped.Data, bytes);
            unmap(context, upload, 0);
            copy(context, local, upload);
            end(context, uploaded);
            flush(context);
            long uploadEnd = Stopwatch.GetTimestamp();

            if (!Wait(uploaded)) return "{\"completed\":false}";
            long firstDone = Stopwatch.GetTimestamp();

            copy(context, readback, local);
            end(context, copiedBack);
            flush(context);
            long submitted = Stopwatch.GetTimestamp();

            if (!Wait(copiedBack)) return "{\"completed\":false}";
            long secondDone = Stopwatch.GetTimestamp();

            Check(map(context, readback, 0, 1, 0, out mapped), "Map read");
            Marshal.Copy(mapped.Data, output, 0, bytes);
            unmap(context, readback, 0);
            long finish = Stopwatch.GetTimestamp();

            Check(Method<RemovedReasonFn>(device, 39)(device), "GetDeviceRemovedReason");

            return "{\"completed\":true,\"timings\":{\"uploadMs\":" + Number(uploadEnd - uploadStart)
                + ",\"syncMs\":" + Number((firstDone - uploadEnd) + (secondDone - submitted))
                + ",\"readbackMs\":" + Number((submitted - firstDone) + (finish - secondDone))
                + ",\"endToEndMs\":" + Number(finish - start)
                + "},\"output\":\"" + Convert.ToBase64String(output) + "\"}";
        }
        finally
        {
            Release(copiedBack);
            Release(uploaded);
            Release(readback);
            Release(local);
            Release(upload);
        }
    }

    // ---- 17.5 experiment: conservative axis-aligned box counts on a compute shader -------------------------------------
    // Request: boxcount <base64 of 16-byte header + xs[n] + ys[n]>, all little-endian float32 / int32:
    //   int32 n, float32 radius, float32 tolerance (must be exactly 1e-5f), int32 0.
    // Limits: n <= MaxBoxPoints (so at most 16*n+16 bytes of GPU memory), finite operands, each either zero or with a
    // magnitude in [1e-30, 1e15] so a flush-to-zero GPU cannot change any comparison. Anything else is an error reply.
    private const int MaxBoxPoints = 4096;
    private const string BoxKernel = @"
cbuffer Params : register(b0) { uint n; float radius; float tolerance; uint unused; };
StructuredBuffer<float> xs : register(t0);
StructuredBuffer<float> ys : register(t1);
RWStructuredBuffer<uint> counts : register(u0);
[numthreads(64, 1, 1)]
void main(uint3 id : SV_DispatchThreadID)
{
    uint i = id.x;
    if (i >= n) return;
    float xi = xs[i];
    float yi = ys[i];
    uint count = 0;
    for (uint j = 0; j < n; j++)
    {
        float xj = xs[j];
        float yj = ys[j];
        float tx = tolerance * ((abs(xi) + abs(xj)) + radius);
        float ty = tolerance * ((abs(yi) + abs(yj)) + radius);
        if (abs(xj - xi) <= radius + tx && abs(yj - yi) <= radius + ty) count++;
    }
    counts[i] = count;
}";
    private static IntPtr computeShader;
    private static int lifetimeMs = 60000;

    private static bool Usable(float value)
    {
        float magnitude = Math.Abs(value);
        if (float.IsNaN(magnitude) || float.IsInfinity(magnitude)) return false;
        return magnitude == 0f || (magnitude >= 1e-30f && magnitude <= 1e15f);
    }

    private static string BlobText(IntPtr blob)
    {
        IntPtr pointer = Method<BlobPointerFn>(blob, 3)(blob);
        int size = (int)Method<BlobSizeFn>(blob, 4)(blob).ToUInt32();
        return size > 0 && size < 8192 ? Marshal.PtrToStringAnsi(pointer, size) : "";
    }

    /// Compiles the kernel once per process. Returns the milliseconds spent, 0 if it already existed.
    private static double EnsureShader()
    {
        if (computeShader != IntPtr.Zero) return 0;
        long started = Stopwatch.GetTimestamp();
        byte[] source = Encoding.ASCII.GetBytes(BoxKernel);
        IntPtr code, errors;
        // Flags1: D3DCOMPILE_ENABLE_STRICTNESS (1 << 11) | D3DCOMPILE_IEEE_STRICTNESS (1 << 13).
        int hr = D3DCompile(source, new UIntPtr((uint)source.Length), "boxcount.hlsl", IntPtr.Zero, IntPtr.Zero,
            "main", "cs_5_0", (1u << 11) | (1u << 13), 0, out code, out errors);
        try
        {
            if (hr < 0)
            {
                string text = errors != IntPtr.Zero ? BlobText(errors) : "";
                throw new InvalidOperationException("D3DCompile failed 0x" + hr.ToString("x8") + " " + text);
            }
            IntPtr bytecode = Method<BlobPointerFn>(code, 3)(code);
            UIntPtr length = Method<BlobSizeFn>(code, 4)(code);
            Check(Method<CreateComputeShaderFn>(device, 18)(device, bytecode, length, IntPtr.Zero, out computeShader),
                "CreateComputeShader");
        }
        finally
        {
            Release(code);
            Release(errors);
        }
        return (Stopwatch.GetTimestamp() - started) * 1000.0 / Stopwatch.Frequency;
    }

    private static IntPtr DataBuffer(int bytes, uint usage, uint bind, uint cpuAccess, uint misc, uint stride, byte[] data)
    {
        BufferDesc desc = new BufferDesc();
        desc.ByteWidth = (uint)bytes;
        desc.Usage = usage;
        desc.BindFlags = bind;
        desc.CpuAccessFlags = cpuAccess;
        desc.MiscFlags = misc;
        desc.StructureByteStride = stride;
        IntPtr buffer;
        if (data == null)
        {
            Check(Method<CreateBufferFn>(device, 3)(device, ref desc, IntPtr.Zero, out buffer), "CreateBuffer");
            return buffer;
        }
        if (data.Length != bytes) throw new InvalidOperationException("initial data size");
        GCHandle pin = GCHandle.Alloc(data, GCHandleType.Pinned);
        try
        {
            SubresourceData initial = new SubresourceData();
            initial.Memory = pin.AddrOfPinnedObject();
            Check(Method<CreateBufferDataFn>(device, 3)(device, ref desc, ref initial, out buffer), "CreateBuffer");
            return buffer;
        }
        finally
        {
            pin.Free();
        }
    }

    /// Same rule as the transfer baseline: the request must fit local headroom and leave max(256 MiB, 10%) free.
    private static void CheckBudget(ulong requestBytes)
    {
        VideoMemoryInfo info;
        if (!Query(0, out info) || info.Budget == 0 || info.CurrentUsage > info.Budget)
            throw new InvalidOperationException("budget unavailable");
        ulong headroom = info.Budget - info.CurrentUsage;
        ulong margin = Math.Max(256UL * 1024 * 1024, info.Budget / 10);
        if (headroom < requestBytes || headroom - requestBytes < margin)
            throw new InvalidOperationException("over budget");
    }

    private static string BoxCount(byte[] payload)
    {
        if (payload.Length < 16) throw new InvalidOperationException("payload");
        int n = BitConverter.ToInt32(payload, 0);
        if (n < 1 || n > MaxBoxPoints || payload.Length != 16 + 8 * n) throw new InvalidOperationException("shape");
        float radius = BitConverter.ToSingle(payload, 4);
        float tolerance = BitConverter.ToSingle(payload, 8);
        if (BitConverter.ToInt32(payload, 12) != 0 || tolerance != 1e-5f || !(radius >= 0f) || !Usable(radius))
            throw new InvalidOperationException("parameters");
        for (int k = 0; k < 2 * n; k++)
            if (!Usable(BitConverter.ToSingle(payload, 16 + 4 * k))) throw new InvalidOperationException("operand");
        if (!Open() || kind != "discrete") throw new InvalidOperationException("adapter not eligible");

        int bytes = 4 * n;
        byte[] xs = new byte[bytes], ys = new byte[bytes], parameters = new byte[16];
        // The class has a method named Buffer, so the framework type is spelled out.
        System.Buffer.BlockCopy(payload, 16, xs, 0, bytes);
        System.Buffer.BlockCopy(payload, 16 + bytes, ys, 0, bytes);
        System.Buffer.BlockCopy(payload, 0, parameters, 0, 12); // n, radius, tolerance; the fourth word stays zero
        byte[] output = new byte[bytes];

        IntPtr xsBuffer = IntPtr.Zero, ysBuffer = IntPtr.Zero, outBuffer = IntPtr.Zero, constants = IntPtr.Zero;
        IntPtr readback = IntPtr.Zero, xsView = IntPtr.Zero, ysView = IntPtr.Zero, outView = IntPtr.Zero;
        IntPtr done = IntPtr.Zero;
        try
        {
            CheckBudget((ulong)(16 * n + 16));
            double compileMs = EnsureShader();
            long start = Stopwatch.GetTimestamp();

            // D3D11_USAGE_DEFAULT = 0, STAGING = 3. Bind: CONSTANT 0x4, SHADER_RESOURCE 0x8, UNORDERED_ACCESS 0x80.
            // CPU access READ 0x20000. Misc: BUFFER_STRUCTURED 0x40 (stride 4). Staging readback has no misc flags (CPU_ACCESS cannot be combined with misc flags).
            xsBuffer = DataBuffer(bytes, 0, 0x8, 0, 0x40, 4, xs);
            ysBuffer = DataBuffer(bytes, 0, 0x8, 0, 0x40, 4, ys);
            constants = DataBuffer(16, 0, 0x4, 0, 0, 0, parameters);
            outBuffer = DataBuffer(bytes, 0, 0x80, 0, 0x40, 4, null);
            readback = DataBuffer(bytes, 3, 0, 0x20000, 0, 0, null);
            done = EventQuery();

            // DXGI_FORMAT_UNKNOWN = 0 for structured buffers; D3D11_(SRV|UAV)_DIMENSION_BUFFER = 1.
            ShaderViewDesc sv = new ShaderViewDesc();
            sv.Format = 0; sv.Dimension = 1; sv.FirstElement = 0; sv.NumElements = (uint)n;
            Check(Method<CreateShaderViewFn>(device, 7)(device, xsBuffer, ref sv, out xsView), "CreateShaderResourceView x");
            Check(Method<CreateShaderViewFn>(device, 7)(device, ysBuffer, ref sv, out ysView), "CreateShaderResourceView y");
            UnorderedViewDesc uv = new UnorderedViewDesc();
            uv.Format = 0; uv.Dimension = 1; uv.FirstElement = 0; uv.NumElements = (uint)n; uv.Flags = 0;
            Check(Method<CreateUnorderedViewFn>(device, 8)(device, outBuffer, ref uv, out outView), "CreateUnorderedAccessView");

            Method<SetShaderFn>(context, 69)(context, computeShader, IntPtr.Zero, 0);
            Method<SetViewsFn>(context, 71)(context, 0, 1, new IntPtr[] { constants });            // CSSetConstantBuffers
            Method<SetViewsFn>(context, 67)(context, 0, 2, new IntPtr[] { xsView, ysView });       // CSSetShaderResources
            Method<SetUnorderedViewsFn>(context, 68)(context, 0, 1, new IntPtr[] { outView },
                new uint[] { 0xFFFFFFFFu });                                                       // CSSetUnorderedAccessViews
            Method<DispatchFn>(context, 41)(context, (uint)((n + 63) / 64), 1, 1);
            // Unbind the output before it is copied.
            Method<SetUnorderedViewsFn>(context, 68)(context, 0, 1, new IntPtr[] { IntPtr.Zero }, new uint[] { 0xFFFFFFFFu });
            Method<SetViewsFn>(context, 67)(context, 0, 2, new IntPtr[] { IntPtr.Zero, IntPtr.Zero });
            Method<CopyResourceFn>(context, 47)(context, readback, outBuffer);
            Method<EndFn>(context, 28)(context, done);
            Method<FlushFn>(context, 111)(context);

            if (!Wait(done)) throw new InvalidOperationException("compute not completed");
            Mapped mapped;
            Check(Method<MapFn>(context, 14)(context, readback, 0, 1, 0, out mapped), "Map read");
            Marshal.Copy(mapped.Data, output, 0, bytes);
            Method<UnmapFn>(context, 15)(context, readback, 0);
            long finish = Stopwatch.GetTimestamp();

            Check(Method<RemovedReasonFn>(device, 39)(device), "GetDeviceRemovedReason");
            CheckBudget(0); // headroom must still be intact with the buffers alive

            return "{\"completed\":true,\"timings\":{\"computeMs\":" + Number(finish - start)
                + ",\"compileMs\":" + compileMs.ToString("R", CultureInfo.InvariantCulture)
                + "},\"counts\":\"" + Convert.ToBase64String(output) + "\"}";
        }
        finally
        {
            Release(done);
            Release(outView);
            Release(ysView);
            Release(xsView);
            Release(readback);
            Release(outBuffer);
            Release(constants);
            Release(ysBuffer);
            Release(xsBuffer);
        }
    }

    // ---- 17.5 page cache: opaque immutable byte pages kept in DEFAULT-usage buffers between requests -------------------
    // The caller owns the eviction policy and verifies every returned byte. These are hard upper bounds only.
    private const int MaxCacheEntryBytes = 8 * 1024 * 1024;
    private const long MaxCacheTotalBytes = 256L * 1024 * 1024;
    private const int MaxCacheEntries = 8192;
    private struct CachedPage { public IntPtr Buffer; public int Bytes; }
    private static readonly Dictionary<string, CachedPage> pages = new Dictionary<string, CachedPage>(StringComparer.Ordinal);
    private static long pageBytes;

    private static string PageKey(string key)
    {
        if (key.Length < 1 || key.Length > 64) throw new InvalidOperationException("key");
        foreach (char c in key)
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) throw new InvalidOperationException("key");
        return key;
    }

    private static bool WithinBudget(ulong requestBytes)
    {
        try { CheckBudget(requestBytes); return true; }
        catch (InvalidOperationException) { return false; }
    }

    private static void Submit(IntPtr destination, IntPtr source)
    {
        IntPtr done = EventQuery();
        try
        {
            Method<CopyResourceFn>(context, 47)(context, destination, source);
            Method<EndFn>(context, 28)(context, done);
            Method<FlushFn>(context, 111)(context);
            if (!Wait(done)) throw new InvalidOperationException("copy not completed");
        }
        finally { Release(done); }
    }

    private static void CacheDelete(string key)
    {
        CachedPage page;
        if (!pages.TryGetValue(key, out page)) return;
        pages.Remove(key);
        pageBytes -= page.Bytes;
        Release(page.Buffer);
    }

    private static void CacheClear()
    {
        foreach (CachedPage page in pages.Values) Release(page.Buffer);
        pages.Clear();
        pageBytes = 0;
        // Release is deferred in D3D11 until the context is flushed.
        if (context != IntPtr.Zero) Method<FlushFn>(context, 111)(context);
    }

    private static string CachePut(string key, byte[] input)
    {
        int bytes = input.Length;
        CacheDelete(key);
        if (!Open() || kind != "discrete") throw new InvalidOperationException("adapter not eligible");
        // Local page plus one transient staging buffer of the same size.
        if (bytes < 1 || bytes > MaxCacheEntryBytes || pageBytes + bytes > MaxCacheTotalBytes
            || pages.Count >= MaxCacheEntries || !WithinBudget(2UL * (ulong)bytes)) return "{\"stored\":false}";

        IntPtr upload = IntPtr.Zero, local = IntPtr.Zero;
        try
        {
            upload = Buffer(bytes, 3, 0, 0x10000);   // STAGING, CPU write
            local = Buffer(bytes, 0, 1, 0);          // DEFAULT, vertex bind, no CPU access
            Mapped mapped;
            Check(Method<MapFn>(context, 14)(context, upload, 0, 2, 0, out mapped), "Map write");
            Marshal.Copy(input, 0, mapped.Data, bytes);
            Method<UnmapFn>(context, 15)(context, upload, 0);
            Submit(local, upload);
            Check(Method<RemovedReasonFn>(device, 39)(device), "GetDeviceRemovedReason");
            if (!WithinBudget(0)) return "{\"stored\":false}";
            CachedPage page = new CachedPage();
            page.Buffer = local;
            page.Bytes = bytes;
            pages.Add(key, page);
            pageBytes += bytes;
            local = IntPtr.Zero; // now owned by the cache
            return "{\"stored\":true}";
        }
        finally
        {
            Release(local);
            Release(upload);
        }
    }

    private static string CacheGet(string key)
    {
        CachedPage page;
        if (!pages.TryGetValue(key, out page)) return "{\"found\":false}";
        // The staging copy is a new allocation, so the budget is checked again. A decline drops the page: it is a miss and
        // the caller reads durable storage.
        if (!WithinBudget((ulong)page.Bytes)) { CacheDelete(key); return "{\"found\":false}"; }
        byte[] output = new byte[page.Bytes];
        IntPtr readback = IntPtr.Zero;
        try
        {
            readback = Buffer(page.Bytes, 3, 0, 0x20000); // STAGING, CPU read
            Submit(readback, page.Buffer);
            Mapped mapped;
            Check(Method<MapFn>(context, 14)(context, readback, 0, 1, 0, out mapped), "Map read");
            Marshal.Copy(mapped.Data, output, 0, output.Length);
            Method<UnmapFn>(context, 15)(context, readback, 0);
            Check(Method<RemovedReasonFn>(device, 39)(device), "GetDeviceRemovedReason");
            if (!WithinBudget(0)) { CacheDelete(key); return "{\"found\":false}"; } // the finally releases the staging copy
            return "{\"found\":true,\"data\":\"" + Convert.ToBase64String(output) + "\"}";
        }
        finally { Release(readback); }
    }

    /// Payload bytes held, plus what the OS reports for this process: local video memory and host memory.
    private static string CacheStat()
    {
        VideoMemoryInfo info;
        string local = Open() && Query(0, out info) ? info.CurrentUsage.ToString(CultureInfo.InvariantCulture) : "null";
        Process self = Process.GetCurrentProcess();
        return string.Format(CultureInfo.InvariantCulture,
            "{{\"entries\":{0},\"payloadBytes\":{1},\"localUsageBytes\":{2},\"hostWorkingSetBytes\":{3},\"hostPrivateBytes\":{4}}}",
            pages.Count, pageBytes, local, self.WorkingSet64, self.PrivateMemorySize64);
    }

    private static string CacheRequest(string line)
    {
        if (line == "cclear") { CacheClear(); return "{\"cleared\":true}"; }
        if (line == "cstat") return CacheStat();
        string[] parts = line.Split(' ');
        if (parts.Length == 3 && parts[0] == "cput") return CachePut(PageKey(parts[1]), Decode(parts[2], MaxCacheEntryBytes));
        if (parts.Length == 2 && parts[0] == "cget") return CacheGet(PageKey(parts[1]));
        if (parts.Length == 2 && parts[0] == "cdel") { CacheDelete(PageKey(parts[1])); return "{\"deleted\":true}"; }
        throw new InvalidOperationException("unknown request");
    }

    // ---- Offload controller: capabilities and box counts over one retained buffer set ----------------------------------
    private static bool priorityLowered;

    /// Asks once that a renderer's work goes first. Only a hint, so a refusal is ignored.
    private static void LowerPriority()
    {
        if (priorityLowered) return;
        priorityLowered = true;
        Guid dxgiDeviceId = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        IntPtr dxgiDevice;
        if (Marshal.QueryInterface(device, ref dxgiDeviceId, out dxgiDevice) < 0) return;
        try { Method<SetThreadPriorityFn>(dxgiDevice, 10)(dxgiDevice, -1); }
        finally { Release(dxgiDevice); }
    }

    private static string Caps()
    {
        if (!Open()) return "null";
        LowerPriority();
        Release(EventQuery()); // prove the completion primitive exists before claiming it
        // D3D11_FEATURE_DOUBLES = 1: one 32-bit BOOL.
        int[] doubles = new int[1];
        bool hasDoubles = Method<CheckFeatureFn>(device, 33)(device, 1, doubles, 4) >= 0 && doubles[0] != 0;
        return "{\"api\":\"d3d11\",\"kind\":\"" + kind + "\",\"adapterId\":\"" + adapterId
            + "\",\"vendorId\":" + (vendorId < 0 ? "null" : vendorId.ToString(CultureInfo.InvariantCulture))
            + ",\"unifiedMemory\":" + (unifiedMemory < 0 ? "null" : unifiedMemory != 0 ? "true" : "false")
            + ",\"doubles\":" + (hasDoubles ? "true" : "false")
            + ",\"maxBufferBytes\":134217728,\"completion\":true}";
    }

    // Request: boxpool <base64>, little-endian. Same kernel, limits and operand rules as boxcount.
    //   int32 n, float32 radius, float32 tolerance, int32 0, uint32 baseVersion, uint32 newVersion (non-zero),
    //   int32 rangeCount, int32 0
    // baseVersion 0: rangeCount 0, then xs[n], ys[n]. Otherwise rangeCount pairs of int32 start,count (ascending, disjoint),
    // then every changed x, then every changed y, in range order. {"stale":true} means the base is not held here.
    private const int PoolHeaderBytes = 32, MaxPoolRanges = 64;
    private static IntPtr poolXs, poolYs, poolCounts, poolConstants, poolReadback;
    private static IntPtr poolXsView, poolYsView, poolCountsView;
    private static IntPtr poolDone, poolDisjoint, poolBegin, poolEnd;
    private static int poolCapacity, poolPoints;
    private static uint poolVersion; // 0 = the contents must not be used as a base

    private static void ReleaseField(ref IntPtr field)
    {
        IntPtr held = field;
        field = IntPtr.Zero;
        Release(held);
    }

    private static void ReleasePool()
    {
        poolVersion = 0; poolCapacity = 0; poolPoints = 0;
        ReleaseField(ref poolXsView); ReleaseField(ref poolYsView); ReleaseField(ref poolCountsView);
        ReleaseField(ref poolXs); ReleaseField(ref poolYs); ReleaseField(ref poolCounts);
        ReleaseField(ref poolConstants); ReleaseField(ref poolReadback);
        ReleaseField(ref poolDone); ReleaseField(ref poolDisjoint); ReleaseField(ref poolBegin); ReleaseField(ref poolEnd);
    }

    private static IntPtr NewQuery(int type)
    {
        QueryDesc desc = new QueryDesc();
        desc.Query = type;
        IntPtr query;
        Check(Method<CreateQueryFn>(device, 24)(device, ref desc, out query), "CreateQuery");
        return query;
    }

    /// Bytes of device memory (staging included) held by a pool of this capacity.
    private static ulong PoolBytes(int capacity) { return 16UL * (ulong)capacity + 16UL; }

    private static void CreatePool(int capacity)
    {
        ReleasePool();
        // Destruction is deferred until a flush; without it the old and the new set would both count against the budget.
        Method<FlushFn>(context, 111)(context);
        try
        {
            int bytes = 4 * capacity;
            // Same usages, bind and misc flags as BoxCount.
            poolXs = DataBuffer(bytes, 0, 0x8, 0, 0x40, 4, null);
            poolYs = DataBuffer(bytes, 0, 0x8, 0, 0x40, 4, null);
            poolCounts = DataBuffer(bytes, 0, 0x80, 0, 0x40, 4, null);
            poolConstants = DataBuffer(16, 0, 0x4, 0, 0, 0, null);
            poolReadback = DataBuffer(bytes, 3, 0, 0x20000, 0, 0, null);
            ShaderViewDesc sv = new ShaderViewDesc();
            sv.Dimension = 1; sv.NumElements = (uint)capacity;
            Check(Method<CreateShaderViewFn>(device, 7)(device, poolXs, ref sv, out poolXsView), "CreateShaderResourceView x");
            Check(Method<CreateShaderViewFn>(device, 7)(device, poolYs, ref sv, out poolYsView), "CreateShaderResourceView y");
            UnorderedViewDesc uv = new UnorderedViewDesc();
            uv.Dimension = 1; uv.NumElements = (uint)capacity;
            Check(Method<CreateUnorderedViewFn>(device, 8)(device, poolCounts, ref uv, out poolCountsView), "CreateUnorderedAccessView");
            // D3D11_QUERY: EVENT 0, TIMESTAMP 2, TIMESTAMP_DISJOINT 3.
            poolDone = NewQuery(0);
            poolBegin = NewQuery(2);
            poolEnd = NewQuery(2);
            poolDisjoint = NewQuery(3);
            poolCapacity = capacity;
        }
        catch { ReleasePool(); throw; }
    }

    /// Writes data[offset .. offset+bytes) at byte `start` of a DEFAULT buffer. Callers have already checked every range:
    /// a box outside the resource can remove the device.
    private static void UploadRange(IntPtr buffer, byte[] data, int offset, int start, int bytes)
    {
        // D3D11_BOX: left, top, front, right, bottom, back; bytes for a buffer, right/bottom/back exclusive.
        uint[] box = new uint[] { (uint)start, 0, 0, (uint)(start + bytes), 1, 1 };
        GCHandle boxPin = GCHandle.Alloc(box, GCHandleType.Pinned);
        try
        {
            GCHandle dataPin = GCHandle.Alloc(data, GCHandleType.Pinned);
            try
            {
                Method<UpdateSubresourceFn>(context, 48)(context, buffer, 0, boxPin.AddrOfPinnedObject(),
                    IntPtr.Add(dataPin.AddrOfPinnedObject(), offset), 0, 0);
            }
            finally { dataPin.Free(); }
        }
        finally { boxPin.Free(); }
    }

    /// Writes the whole 16-byte constant buffer from the start of `data`. UpdateSubresource takes no box for a constant
    /// buffer, so its size must equal what is read here.
    private static void UploadConstants(byte[] data)
    {
        GCHandle pin = GCHandle.Alloc(data, GCHandleType.Pinned);
        try
        {
            Method<UpdateSubresourceFn>(context, 48)(context, poolConstants, 0, IntPtr.Zero, pin.AddrOfPinnedObject(), 0, 0);
        }
        finally { pin.Free(); }
    }

    /// GPU time between the two timestamps, or null when the driver has no reliable answer. Call after the event completed.
    private static string KernelMs()
    {
        DisjointData disjoint;
        ulong begin, end;
        GetTimestampFn read = Method<GetTimestampFn>(context, 29);
        if (Method<GetDisjointFn>(context, 29)(context, poolDisjoint, out disjoint, 16, 0) != 0
            || read(context, poolBegin, out begin, 8, 0) != 0 || read(context, poolEnd, out end, 8, 0) != 0
            || disjoint.Disjoint != 0 || disjoint.Frequency == 0 || end < begin) return "null";
        return ((end - begin) * 1000.0 / disjoint.Frequency).ToString("R", CultureInfo.InvariantCulture);
    }

    private static string BoxPool(byte[] payload)
    {
        if (payload.Length < PoolHeaderBytes) throw new InvalidOperationException("payload");
        int n = BitConverter.ToInt32(payload, 0);
        float radius = BitConverter.ToSingle(payload, 4);
        float tolerance = BitConverter.ToSingle(payload, 8);
        uint baseVersion = BitConverter.ToUInt32(payload, 16), newVersion = BitConverter.ToUInt32(payload, 20);
        int rangeCount = BitConverter.ToInt32(payload, 24);
        if (n < 1 || n > MaxBoxPoints || rangeCount < 0 || rangeCount > MaxPoolRanges || newVersion == 0
            || (baseVersion == 0 && rangeCount != 0)) throw new InvalidOperationException("shape");
        if (BitConverter.ToInt32(payload, 12) != 0 || BitConverter.ToInt32(payload, 28) != 0 || tolerance != 1e-5f
            || !(radius >= 0f) || !Usable(radius)) throw new InvalidOperationException("parameters");
        int data = PoolHeaderBytes + 8 * rangeCount;
        if (payload.Length < data) throw new InvalidOperationException("shape");

        // A full upload is the single range [0, n).
        int[] starts = baseVersion == 0 ? new int[] { 0 } : new int[rangeCount];
        int[] counts = baseVersion == 0 ? new int[] { n } : new int[rangeCount];
        int changed = baseVersion == 0 ? n : 0, next = 0;
        for (int r = 0; r < rangeCount; r++)
        {
            int start = BitConverter.ToInt32(payload, PoolHeaderBytes + 8 * r);
            int count = BitConverter.ToInt32(payload, PoolHeaderBytes + 8 * r + 4);
            if (count < 1 || count > n || start < next || start > n - count) throw new InvalidOperationException("range");
            starts[r] = start;
            counts[r] = count;
            next = start + count;
            changed += count;
        }
        if (payload.Length != data + 8 * changed) throw new InvalidOperationException("shape");
        for (int k = 0; k < 2 * changed; k++)
            if (!Usable(BitConverter.ToSingle(payload, data + 4 * k))) throw new InvalidOperationException("operand");
        if (!Open() || kind != "discrete") throw new InvalidOperationException("adapter not eligible");
        if (baseVersion != 0 && (poolVersion != baseVersion || poolPoints != n)) return "{\"stale\":true}";

        LowerPriority();
        int capacity = 64;
        while (capacity < n) capacity *= 2;
        bool grow = capacity > poolCapacity;
        CheckBudget(grow ? PoolBytes(capacity) : 0);
        double compileMs = EnsureShader();
        long started = Stopwatch.GetTimestamp();

        // From here on a failure leaves no version, so half-written contents can never be taken for a base.
        poolVersion = 0;
        if (grow) CreatePool(capacity);
        int xsAt = data, ysAt = data + 4 * changed;
        for (int r = 0; r < starts.Length; r++)
        {
            UploadRange(poolXs, payload, xsAt, 4 * starts[r], 4 * counts[r]);
            UploadRange(poolYs, payload, ysAt, 4 * starts[r], 4 * counts[r]);
            xsAt += 4 * counts[r];
            ysAt += 4 * counts[r];
        }
        // n, radius, tolerance and the zero word, exactly as laid out in the header.
        UploadConstants(payload);

        EndFn begin = Method<EndFn>(context, 27), end = Method<EndFn>(context, 28);
        Method<SetShaderFn>(context, 69)(context, computeShader, IntPtr.Zero, 0);
        Method<SetViewsFn>(context, 71)(context, 0, 1, new IntPtr[] { poolConstants });
        Method<SetViewsFn>(context, 67)(context, 0, 2, new IntPtr[] { poolXsView, poolYsView });
        Method<SetUnorderedViewsFn>(context, 68)(context, 0, 1, new IntPtr[] { poolCountsView }, new uint[] { 0xFFFFFFFFu });
        begin(context, poolDisjoint);
        end(context, poolBegin); // a timestamp has no Begin
        Method<DispatchFn>(context, 41)(context, (uint)((n + 63) / 64), 1, 1);
        end(context, poolEnd);
        end(context, poolDisjoint);
        Method<SetUnorderedViewsFn>(context, 68)(context, 0, 1, new IntPtr[] { IntPtr.Zero }, new uint[] { 0xFFFFFFFFu });
        Method<SetViewsFn>(context, 67)(context, 0, 2, new IntPtr[] { IntPtr.Zero, IntPtr.Zero });
        Method<CopyResourceFn>(context, 47)(context, poolReadback, poolCounts);
        end(context, poolDone);
        Method<FlushFn>(context, 111)(context);

        if (!Wait(poolDone)) throw new InvalidOperationException("compute not completed");
        byte[] output = new byte[4 * n]; // the rest of the capacity was not written and is not read
        Mapped mapped;
        Check(Method<MapFn>(context, 14)(context, poolReadback, 0, 1, 0, out mapped), "Map read");
        Marshal.Copy(mapped.Data, output, 0, output.Length);
        Method<UnmapFn>(context, 15)(context, poolReadback, 0);
        string kernelMs = KernelMs();
        long finished = Stopwatch.GetTimestamp();

        Check(Method<RemovedReasonFn>(device, 39)(device), "GetDeviceRemovedReason");
        CheckBudget(0);
        poolPoints = n;
        poolVersion = newVersion;
        return "{\"completed\":true,\"version\":" + newVersion.ToString(CultureInfo.InvariantCulture)
            + ",\"timings\":{\"computeMs\":" + Number(finished - started)
            + ",\"compileMs\":" + compileMs.ToString("R", CultureInfo.InvariantCulture)
            + ",\"kernelMs\":" + kernelMs
            + "},\"counts\":\"" + Convert.ToBase64String(output) + "\"}";
    }

    /// Returns the retained buffers to the system. Bindings hold references and destruction waits for a flush.
    private static string Trim()
    {
        ReleasePool();
        if (context != IntPtr.Zero)
        {
            Method<FlushFn>(context, 110)(context); // ClearState
            Method<FlushFn>(context, 111)(context);
        }
        return "{\"trimmed\":true}";
    }

    // Longest legitimate request: "cput <64 hex> <base64 of MaxCacheEntryBytes>".
    private const int MaxLineChars = (MaxCacheEntryBytes + 2) / 3 * 4 + 96;
    private const int MaxTransferBytes = 4 * 1024 * 1024;
    // Above the largest valid boxcount payload, so that a too-large n still reaches the shape check.
    private const int MaxBoxPayloadBytes = 96 * 1024;

    /// Bounds the text before decoding it and the bytes after.
    private static byte[] Decode(string text, int maxBytes)
    {
        if (text.Length > (maxBytes + 2) / 3 * 4) throw new InvalidOperationException("payload too large");
        byte[] bytes = Convert.FromBase64String(text);
        if (bytes.Length > maxBytes) throw new InvalidOperationException("payload too large");
        return bytes;
    }

    /// ReadLine with a cap: an oversized line is never materialized. Null at end of input or on overflow.
    private static string ReadRequest(TextReader input, out bool oversized)
    {
        oversized = false;
        StringBuilder line = new StringBuilder();
        int c;
        while ((c = input.Read()) >= 0 && c != '\n')
        {
            if (line.Length >= MaxLineChars) { oversized = true; return null; }
            line.Append((char)c);
        }
        if (c < 0 && line.Length == 0) return null;
        if (line.Length > 0 && line[line.Length - 1] == '\r') line.Length--;
        return line.ToString();
    }

    // ---- Managed lifetime (offload controller only) --------------------------------------------------------------------
    // Two arguments: absolute lifetime and idle limit, both in ms. Without the second one the older single limit applies.
    // The exit code tells the parent why the process ended. The first two are a planned end (gpu-page-cache.ts), not a fault.
    private const uint ExitIdle = 40, ExitLifetime = 41, ExitStuck = 42;
    private const int StuckRequestMs = 30000;
    private static readonly Stopwatch uptime = Stopwatch.StartNew();
    private static long activityMs; // when the current request arrived, or the last one ended
    private static int working;

    [DllImport("kernel32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    /// Marks the start (1) or end (0) of a request.
    private static void Activity(int busy)
    {
        Interlocked.Exchange(ref activityMs, uptime.ElapsedMilliseconds);
        Interlocked.Exchange(ref working, busy);
    }

    /// Ends the process at once, even if the main thread never returns from a driver call. The OS then frees everything.
    private static void Supervise(int idleMs)
    {
        for (;;)
        {
            Thread.Sleep(250);
            // Activity is read before the clock, so that a request arriving in between cannot look old.
            bool busy = Thread.VolatileRead(ref working) != 0;
            long since = Interlocked.Read(ref activityMs), now = uptime.ElapsedMilliseconds;
            uint code = 0;
            if (busy && now - since > StuckRequestMs) code = ExitStuck;
            else if (!busy && now - since > idleMs) code = ExitIdle;
            // A running request gets the time it may legitimately need, but no more.
            else if (now > lifetimeMs + (busy ? StuckRequestMs : 0)) code = ExitLifetime;
            if (code != 0) TerminateProcess(GetCurrentProcess(), code);
        }
    }

    private static int Main(string[] args)
    {
        // The caller may ask for a longer lifetime (bounded) for a headless run; the default is the diagnostic's 60 s.
        int requested, idleMs = 0;
        if (args.Length == 1 && int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out requested))
            lifetimeMs = Math.Max(1000, Math.Min(1800000, requested));
        else if (args.Length == 2 && int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out requested)
            && int.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out idleMs))
        {
            lifetimeMs = Math.Max(1000, Math.Min(86400000, requested));
            idleMs = Math.Max(1000, Math.Min(1800000, idleMs));
        }
        else idleMs = 0;
        // Last resort if the parent dies or a driver call never returns.
        Thread watchdog = new Thread(delegate()
        {
            if (idleMs > 0) Supervise(idleMs);
            Thread.Sleep(lifetimeMs);
            Process.GetCurrentProcess().Kill();
        });
        watchdog.IsBackground = true;
        watchdog.Start();

        StreamReader input = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII, false, 65536);
        StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 65536);
        try
        {
            string line;
            bool oversized;
            while ((line = ReadRequest(input, out oversized)) != null)
            {
                string reply;
                Activity(1);
                try
                {
                    if (line == "describe") reply = Describe();
                    else if (line == "budget") reply = Budget();
                    else if (line.StartsWith("transfer ", StringComparison.Ordinal))
                        reply = Transfer(Decode(line.Substring(9), MaxTransferBytes));
                    else if (line.StartsWith("boxcount ", StringComparison.Ordinal))
                        reply = BoxCount(Decode(line.Substring(9), MaxBoxPayloadBytes));
                    else if (line.StartsWith("boxpool ", StringComparison.Ordinal))
                        reply = BoxPool(Decode(line.Substring(8), MaxBoxPayloadBytes));
                    else if (line == "caps") reply = Caps();
                    else if (line == "trim") reply = Trim();
                    else reply = CacheRequest(line);
                }
                catch (Exception error)
                {
                    Console.Error.WriteLine(error.Message);
                    reply = "{\"error\":true}";
                }
                output.Write(reply);
                output.Write('\n');
                output.Flush();
                Activity(0);
            }
            if (!oversized) return 0;
            // Fail closed: the rest of the stream cannot be trusted, so answer once and exit, releasing everything.
            output.Write("{\"error\":true}\n");
            output.Flush();
            return 2;
        }
        finally
        {
            ReleasePool(); // before CacheClear, whose flush completes the destruction
            CacheClear();
            Release(computeShader);
            Release(adapter3);
            Release(context);
            Release(device);
        }
    }
}
