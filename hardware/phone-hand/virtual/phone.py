import asyncio
import contextlib
import re
import socket
import sys
import tempfile

from bumble.controller import Controller
from bumble.core import AdvertisingData
from bumble.device import Device, Peer
from bumble.hci import (
    HCI_COMMAND_STATUS_PENDING,
    HCI_CONNECTION_TIMEOUT_ERROR,
    HCI_SUCCESS,
    Address,
    HCI_Read_Remote_Version_Information_Complete_Event,
)
from bumble.host import Host
from bumble.keys import MemoryKeyStore
from bumble.link import LocalLink
from bumble.pairing import PairingConfig
from bumble.transport.tcp_server import open_tcp_server_transport_with_socket

COMMAND = "4C1F0002-6D2A-4B53-9F0E-5A1C7E3B9D10"
REPLY = "4C1F0003-6D2A-4B53-9F0E-5A1C7E3B9D10"
WAKE = "4C1F0012-6D2A-4B53-9F0E-5A1C7E3B9D10"
HID_SERVICE = "1812"
REPORT_MAP = "2A4B"
REPORT = "2A4D"
REPORT_REFERENCE = "2908"
TOUCH, TEXT = 3, 4
HAND, RESTING = "Himawari Hand", "Himawari Hand Rest"


class Failed(Exception):
    pass


def hold(what, holds):
    if not holds:
        raise Failed(what)


def same(uuid, text):
    return uuid.to_hex_str("-").upper() == text


class BoardRadio(Controller):
    def on_hci_read_remote_version_information_command(self, command):
        self._send_hci_command_status(HCI_COMMAND_STATUS_PENDING, command.op_code)
        self.send_hci_packet(
            HCI_Read_Remote_Version_Information_Complete_Event(
                status=HCI_SUCCESS,
                connection_handle=command.connection_handle,
                version=self.hci_version,
                manufacturer_name=0xFFFF,
                subversion=self.lmp_subversion,
            )
        )


class Board:
    def __init__(self, program, memory):
        self.program, self.memory = program, memory
        self.lines = []
        self.heard = asyncio.Event()

    @contextlib.asynccontextmanager
    async def on(self, air):
        place = socket.create_server(("127.0.0.1", 0))
        port = place.getsockname()[1]
        async with await open_tcp_server_transport_with_socket(place) as radio:
            self.radio = BoardRadio("board", host_source=radio.source, host_sink=radio.sink, link=air, public_address="02:11:22:33:44:55")
            self.process = await asyncio.create_subprocess_exec(
                self.program,
                env={"BOARD_MEMORY": self.memory, "BOARD_RADIO": str(port)},
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
            )
            listening = asyncio.create_task(self.listen())
            try:
                yield self
            finally:
                if self.process.returncode is None:
                    self.process.kill()
                await self.process.wait()
                await listening
                air.remove_controller(self.radio)

    def answers_scans_with(self):
        said = AdvertisingData.from_bytes(bytes(self.radio.le_legacy_advertiser.scan_response_data))
        return said.get(AdvertisingData.COMPLETE_LOCAL_NAME)

    async def listen(self):
        while line := await self.process.stdout.readline():
            print("board:", line.decode(errors="replace").rstrip(), flush=True)
            self.lines.append(line.decode(errors="replace").rstrip())
            self.heard.set()

    async def says(self, shape, within=10):
        seen = 0
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(within):
                while True:
                    while seen < len(self.lines):
                        if re.search(shape, self.lines[seen]):
                            return self.lines[seen]
                        seen += 1
                    self.heard.clear()
                    await self.heard.wait()
        raise Failed(f"the board never said {shape}")


class Phone:
    def __init__(self, air):
        self.device = Device(name="Phone", address=Address("C1:F1:F2:F3:F4:F5"), host=Host())
        self.radio = self.device.host.controller = Controller("phone", link=air, public_address="F0:F1:F2:F3:F4:F5")
        self.device.keystore = MemoryKeyStore()
        self.device.pairing_config_factory = lambda _: PairingConfig(
            sc=True, mitm=False, bonding=True, identity_address_type=PairingConfig.AddressType.RANDOM
        )
        self.touches, self.texts, self.replies = [], [], asyncio.Queue()

    def loses_sight(self):
        for link in list(self.radio.le_connections.values()):
            self.radio.on_le_disconnected(link, HCI_CONNECTION_TIMEOUT_ERROR)

    async def find(self, name, board):
        found = asyncio.get_running_loop().create_future()

        def look(seen):
            if board.answers_scans_with() == name and not found.done():
                found.set_result(seen.address)

        self.device.on("advertisement", look)
        await self.device.start_scanning(active=True)
        try:
            return await asyncio.wait_for(found, 10)
        except TimeoutError:
            raise Failed(f"{name} is not in the air") from None
        finally:
            await self.device.stop_scanning()
            self.device.remove_listener("advertisement", look)

    async def join(self, name, board):
        address = await self.find(name, board)
        self.link = await self.device.connect(address)
        self.peer = Peer(self.link)
        await self.peer.request_mtu(185)
        await self.peer.discover_all()
        return address

    def places(self, uuid):
        return [one for service in self.peer.services for one in service.characteristics if same(one.uuid, uuid)]

    def place(self, uuid):
        found = self.places(uuid)
        hold(f"the phone finds {uuid}", len(found) == 1)
        return found[0]

    async def listen(self):
        for report in self.places(REPORT):
            reference = next((one for one in report.descriptors if same(one.type, REPORT_REFERENCE)), None)
            hold("each report says which one it is", reference)
            number, direction = await self.peer.gatt_client.read_value(reference)
            if direction == 1:
                heard = {TOUCH: self.touches, TEXT: self.texts}.get(number, [])
                await self.peer.subscribe(report, lambda value, into=heard: into.append(bytes(value)))
        await self.peer.subscribe(self.place(REPLY), lambda value: self.replies.put_nowait(bytes(value).decode()))

    async def order(self, words):
        await self.place(COMMAND).write_value(words.encode(), with_response=True)
        return await asyncio.wait_for(self.replies.get(), 5)

    async def leave(self):
        await self.link.disconnect()


async def refused(doing):
    try:
        await asyncio.wait_for(doing, 5)
    except Exception:
        return True
    return False


async def pairs_and_is_a_finger(phone, board):
    address = await phone.join(HAND, board)
    hold("the phone finds an input device", any(same(one.uuid, HID_SERVICE) for one in phone.peer.services))
    hold("the report map is whole", bytes(await phone.place(REPORT_MAP).read_value())[-1] == 0xC0)
    hold("a stranger is not obeyed", await refused(phone.place(COMMAND).write_value(b"1 ping", with_response=True)))
    await asyncio.wait_for(phone.link.pair(), 15)
    await board.says(r"^link encrypted status=0 bonds=1$")
    await phone.listen()
    hold("ping", re.fullmatch(r"1 ok finger-\d+", await phone.order("1 ping")))
    hold("tap", await phone.order("2 tap 5000 2500") == "2 ok")
    hold("one finger went down there and up again", [(one[0] & 1, one[2] | one[3] << 8, one[4] | one[5] << 8) for one in phone.touches][0] == (1, 5000, 2500) and phone.touches[-1][0] & 1 == 0)
    hold("type", await phone.order("3 type 你") == "3 ok")
    hold("the character arrives", (0x4F60).to_bytes(2, "little") in phone.texts)
    await phone.place(COMMAND).write_value(b"4 rest", with_response=True)
    await board.says("^restart$")
    return address


async def rests_and_wakes(phone, board):
    await board.says("resting=1 bonds=1 .* finger=0 orders=0 wake=1$")
    await phone.join(RESTING, board)
    await phone.place(WAKE).write_value(b"wake", with_response=True)
    await board.says("^restart$")


async def is_known_again(phone, board, before):
    await board.says("resting=0 bonds=1 .* finger=1 orders=1 wake=0$")
    hold("it has the same address", await phone.join(HAND, board) == before)
    await asyncio.wait_for(phone.link.encrypt(), 10)
    await board.says(r"^link encrypted status=0 bonds=1$")
    await phone.listen()
    hold("ping", (await phone.order("1 ping")).startswith("1 ok"))


async def pairs_again_after_the_phone_forgot(phone, board):
    phone.device.keystore = MemoryKeyStore()
    await phone.join(HAND, board)
    hold("a phone that forgot is a stranger again", await refused(phone.place(COMMAND).write_value(b"1 ping", with_response=True)))
    await asyncio.wait_for(phone.link.pair(), 15)
    await board.says(r"^link encrypted status=0 bonds=1$")
    await phone.listen()
    hold("ping", (await phone.order("1 ping")).startswith("1 ok"))


async def walk(program):
    with tempfile.TemporaryDirectory() as memory:
        air = LocalLink()
        phone = Phone(air)
        await phone.device.power_on()
        async with Board(program, memory).on(air) as board:
            address = await pairs_and_is_a_finger(phone, board)
        phone.loses_sight()
        async with Board(program, memory).on(air) as board:
            await rests_and_wakes(phone, board)
        phone.loses_sight()
        async with Board(program, memory).on(air) as board:
            await is_known_again(phone, board, address)
            await phone.leave()
            await board.says("^restart$")
        phone.loses_sight()
        async with Board(program, memory).on(air) as board:
            await rests_and_wakes(phone, board)
        phone.loses_sight()
        async with Board(program, memory).on(air) as board:
            await pairs_again_after_the_phone_forgot(phone, board)


try:
    asyncio.run(asyncio.wait_for(walk(sys.argv[1]), 90))
except Failed as failed:
    sys.exit(f"PHONE_HAND_VIRTUAL_FAILED {failed}")
print("PHONE_HAND_VIRTUAL_OK")
