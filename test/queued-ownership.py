"""Darwin transport qualification: ordinary short streams, with retained senders."""
import array
from contextlib import ExitStack
import socket

def transfer(round_number, count=12, retained=True):
    with ExitStack() as stack:
        def pair():
            return tuple(stack.enter_context(s) for s in socket.socketpair())
        sender, receiver = pair()
        pending = []
        for index in range(count):
            writer, source = pair()
            payload = bytes((round_number, index))
            rights = array.array("i", [source.fileno()])
            assert sender.sendmsg([bytes([index])], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, rights)]) == 1
            if not retained: source.close()
            writer.sendall(payload)
            writer.shutdown(socket.SHUT_WR)
            pending.append((writer, source, payload))

        for index, (writer, source, expected) in enumerate(pending):
            data, ancillary, flags, _ = receiver.recvmsg(1, socket.CMSG_SPACE(rights.itemsize))
            assert not flags & socket.MSG_CTRUNC and data == bytes([index])
            (level, kind, raw), = ancillary
            assert level == socket.SOL_SOCKET and kind == socket.SCM_RIGHTS
            fds = array.array("i")
            fds.frombytes(raw)
            (fd,) = fds
            with socket.socket(fileno=fd) as received:
                source.close()  # recvmsg installed the receiver's independent reference
                received.settimeout(2)
                chunks = []
                while chunk := received.recv(4096):
                    chunks.append(chunk)
                assert b"".join(chunks) == expected
                received.sendall(expected)
                received.shutdown(socket.SHUT_WR)
                writer.settimeout(2)
                assert writer.recv(2, socket.MSG_WAITALL) == expected
                assert not writer.recv(1)
            writer.close()  # completed connections close while others are still queued

if __name__ == "__main__":
    try:
        for number in range(16): transfer(number, retained=False)
    except (OSError, AssertionError) as e: print("original baseline lost bytes during socket churn", type(e).__name__, flush=True)
    else: print("original control did not reproduce loss", flush=True)
    for number in range(16):
        transfer(number)
    print("192 queued socket transfers preserved data, reverse writes and EOF with acknowledged ownership")
