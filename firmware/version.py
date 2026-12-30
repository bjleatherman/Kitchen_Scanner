# Names each build after the code in it, so the site and the monitor can say if a board is up to date.
# The name is a hash of the files that end up on the board, so it's the same on every branch and
# computer with the same code. site/scripts/firmware-version.mjs works it out the same way.
import hashlib
import os
import subprocess
import time

Import("env")  # noqa: F821

folder = env.subst("$PROJECT_DIR")
files = open(os.path.join(folder, "..", "shared", "firmware-files.txt")).read().split()


def git(*args):
    return subprocess.run(["git", "-C", folder, *args], capture_output=True, check=True).stdout


def name_of(commit):
    return hashlib.sha256(git("ls-tree", "-r", commit, "--", *files)).hexdigest()[:8]


def date_of(commit):
    return int(git("log", "-1", "--format=%ct", commit))


def utc(seconds):
    return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(seconds))


try:
    version, date = name_of("HEAD"), date_of("HEAD")
    if git("status", "--porcelain", "--", *files).strip():
        version += "+"  # has changes that aren't committed
except (OSError, subprocess.CalledProcessError):
    version, date = "unknown", 0

text = (
    f'#define FIRMWARE_ID "{version}"\n'
    f'#define FIRMWARE_BUILD "{env.subst("$PIOENV")}"\n'
    f"#define FIRMWARE_DATE {date}\n"
    f'#define FIRMWARE_DATE_TEXT "{utc(date)}"\n'
)
generated = env.subst("$BUILD_DIR/generated")
header = os.path.join(generated, "firmware_id.h")
if not os.path.exists(header) or open(header).read() != text:  # leaving it alone saves a rebuild
    os.makedirs(generated, exist_ok=True)
    with open(header, "w") as f:
        f.write(text)
env.Append(CPPPATH=[generated])


def show_latest(*_, **__):
    print(f"This folder:       {version}, {utc(date)}")
    for branch in ("main", "test"):
        git("fetch", "-q", "origin", branch)
        print(f"Latest on {branch}:    {name_of('FETCH_HEAD')}, {utc(date_of('FETCH_HEAD'))}")
    print("To see what's on the board, open the monitor and press v.")


env.AddCustomTarget("latest", None, show_latest, "Latest firmware", "Shows the newest version on GitHub")
