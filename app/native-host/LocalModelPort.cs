using System;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace XM.Native {
    internal static class LocalModelPort {
        internal const int Default = 11435;

        internal static int Choose(int preferred = Default) {
            int port = Probe(preferred);
            return port != 0 ? port : Probe(0);
        }

        private static int Probe(int port) {
            var listener = new TcpListener(IPAddress.Loopback, port) { ExclusiveAddressUse = true };
            try {
                listener.Start();
                return ((IPEndPoint)listener.LocalEndpoint).Port;
            } catch (SocketException error) {
                if (port == 0 || (error.SocketErrorCode != SocketError.AddressAlreadyInUse && error.SocketErrorCode != SocketError.AccessDenied)) throw;
                return 0;
            } finally { listener.Stop(); }
        }

        [DllImport("iphlpapi.dll")]
        private static extern uint GetExtendedTcpTable(IntPtr table, ref int length, bool sort, int family, int tableClass, uint reserved);

        internal static bool IsOwned(int port, int pid) {
            const uint insufficientBuffer = 122;
            const int ipv4 = 2, ownerPidListeners = 3, rowSize = 24;
            int length = 0;
            if (GetExtendedTcpTable(IntPtr.Zero, ref length, false, ipv4, ownerPidListeners, 0) != insufficientBuffer) return false;
            for (int retry = 0; retry < 3; retry++) {
                IntPtr table = Marshal.AllocHGlobal(length);
                try {
                    uint status = GetExtendedTcpTable(table, ref length, false, ipv4, ownerPidListeners, 0);
                    if (status == insufficientBuffer) continue;
                    if (status != 0) return false;
                    int rows = Marshal.ReadInt32(table);
                    for (int i = 0; i < rows; i++) {
                        // MIB_TCPROW_OWNER_PID stores the IPv4 address and port in network order.
                        int row = 4 + i * rowSize;
                        if (Marshal.ReadInt32(table, row + 4) != 0x0100007f) continue;
                        int localPort = Marshal.ReadByte(table, row + 8) * 256 + Marshal.ReadByte(table, row + 9);
                        if (localPort == port) return Marshal.ReadInt32(table, row + 20) == pid;
                    }
                    return false;
                } finally { Marshal.FreeHGlobal(table); }
            }
            return false;
        }
    }
}
