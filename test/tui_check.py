"""Runs the UI in a real pseudo-terminal (pty) and takes screenshots.

Usage: python3 test/tui_check.py <output_dir>
Starts the mock server, opens the app in a 120x34 terminal, presses keys,
and saves the screen text and a PNG image at every step. The app starts the
chat service for the test data folder; it is stopped at the end.
"""
import os, sys, pty, time, select, fcntl, termios, struct, subprocess, tempfile, json
import pyte
from PIL import Image, ImageDraw, ImageFont

COLS, ROWS = 120, 34
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/tui"
os.makedirs(OUT, exist_ok=True)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "packages", "tui", "dist", "index.js")

mock = subprocess.Popen(["node", os.path.join(ROOT, "test", "mock-server.mjs")],
                        env={**os.environ, "PORT": "47811", "DELAY": "35"}, stdout=subprocess.PIPE, text=True)
base = mock.stdout.readline().strip()
home = tempfile.mkdtemp(prefix="panallel-tui-")

env = {**os.environ, "TERM": "xterm-256color", "FORCE_COLOR": "3", "COLORTERM": "truecolor",
       "PANALLEL_HOME": home, "PANALLEL_DEEPSEEK_BASE_URL": f"{base}/deepseek",
       "PANALLEL_OPENAI_BASE_URL": f"{base}/v1", "PANALLEL_OPENAI_AUTH_BASE": f"{base}/auth",
       "BROWSER": os.path.join(ROOT, "test", "fakebin", "xdg-open"),
       "PATH": os.path.join(ROOT, "test", "fakebin") + os.pathsep + os.environ.get("PATH", "")}

pid, fd = pty.fork()
if pid == 0:
    os.execvpe("node", ["node", APP], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))

screen = pyte.Screen(COLS, ROWS)
stream = pyte.ByteStream(screen)

def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                return
            stream.feed(data)

def send(s, wait=0.4):
    os.write(fd, s.encode())
    pump(wait)

def type_text(s):
    for ch in s:
        os.write(fd, ch.encode())
        pump(0.01)

# --- PNG rendering ---
FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 15)
FONT_B = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 15)
CW, CH = 9, 19
PALETTE = {"black": (30, 30, 36), "red": (240, 98, 98), "green": (120, 200, 120), "brown": (229, 192, 123),
           "yellow": (229, 192, 123), "blue": (97, 175, 239), "magenta": (198, 120, 221), "cyan": (86, 182, 194),
           "white": (220, 223, 228), "default": (220, 223, 228), "brightblack": (110, 116, 130),
           "gray": (110, 116, 130), "brightred": (255, 120, 120), "brightgreen": (150, 220, 150),
           "brightyellow": (240, 210, 140), "brightblue": (130, 190, 250), "brightmagenta": (215, 150, 235),
           "brightcyan": (110, 200, 210), "brightwhite": (255, 255, 255)}
BG = (24, 25, 30)

def color(c, default):
    if c == "default":
        return default
    if c in PALETTE:
        return PALETTE[c]
    if isinstance(c, str) and len(c) == 6:
        try:
            return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))
        except ValueError:
            pass
    return default

def snap(name):
    txt = "\n".join(screen.display)
    with open(os.path.join(OUT, f"{name}.txt"), "w") as f:
        f.write(txt)
    img = Image.new("RGB", (COLS * CW + 20, ROWS * CH + 20), BG)
    d = ImageDraw.Draw(img)
    for y in range(ROWS):
        row = screen.buffer[y]
        for x in range(COLS):
            ch = row[x]
            fg = color(ch.fg, PALETTE["default"])
            bg = color(ch.bg, BG)
            if ch.reverse:
                fg, bg = (bg if bg != BG else (24, 25, 30)), (fg if ch.fg != "default" else PALETTE["white"])
            px, py = 10 + x * CW, 10 + y * CH
            if bg != BG:
                d.rectangle([px, py, px + CW - 1, py + CH - 1], fill=bg)
            if ch.data.strip():
                d.text((px, py + 1), ch.data, font=FONT_B if ch.bold else FONT, fill=fg)
    img.save(os.path.join(OUT, f"{name}.png"))
    print(f"--- {name} ---")
    print(txt)

try:
    pump(2.0)
    snap("01_welcome")

    type_text("/key deepseek")
    send("\r", 0.6)
    snap("02_key_prompt")
    send("sk-test-deepseek", 0.3)
    send("\r", 0.8)

    type_text("Hi! Can you write a short greeting function in TypeScript?")
    send("\r", 0.5)
    pump(0.25)
    snap("03_thinking")
    pump(4.0)
    snap("04_reply")

    send("\x12", 0.6)  # ctrl+r: show the thinking
    snap("05_thinking_shown")
    send("\x12", 0.4)

    send("\x10", 1.2)  # ctrl+p: model picker
    snap("06_model_picker")
    send("\x1b[B", 0.3)  # down arrow: deepseek-v4-pro
    send("\r", 0.6)

    type_text("/help")
    send("\r", 0.6)
    snap("07_help")
    send("\x1b", 0.6)

    send("\t", 0.5)  # go to the chat list
    snap("08_chat_list")
    send("\t", 0.3)

    # ChatGPT sign-in (the fake browser opens the authorize page and approves)
    type_text("/login chatgpt")
    send("\r", 0.15)
    snap("09_login")
    pump(4.0)
    snap("10_after_login")
    type_text("Hi ChatGPT, am I talking through my plan?")
    send("\r", 0.3)
    pump(2.5)
    snap("11_chatgpt_reply")

    with open(os.path.join(home, "settings.json")) as f:
        print("settings:", f.read())
    print("credentials mode:", oct(os.stat(os.path.join(home, "credentials.json")).st_mode & 0o777))
    print("chats:", os.listdir(os.path.join(home, "chats")))
    print("service token mode:", oct(os.stat(os.path.join(home, "service-token")).st_mode & 0o777))

    send("\x03", 1.0)  # ctrl+c
finally:
    try:
        os.kill(pid, 9)
    except OSError:
        pass
    # The chat service keeps running after the app quits; stop it.
    subprocess.run(["node", APP, "service", "stop"], env=env)
    mock.terminate()
