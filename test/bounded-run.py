import os, signal, subprocess, sys
from pathlib import Path
timeout, name, *cmd = sys.argv[1:]
path=Path(os.environ['RUNNER_TEMP'],'stream-probe',name+'.log')
with path.open('w') as log:
    process=subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT,start_new_session=True)
    try:
        code=process.wait(int(timeout))
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        print(f'{name} exceeded {timeout}s',flush=True)
        code=124
if code: print(''.join(path.read_text().splitlines(keepends=True)[-50:]), flush=True)
print(name, code, flush=True)
sys.exit(code)
