import json
import sys

GRUB_CONFIG = '/boot/grub/grub.cfg'
GRUB_ENVIRONMENT = '/boot/grub/grubenv'
BOOT_DIRECTORY = '/boot'
READ_NEXT_BOOT_KERNEL = (
    'import pathlib, re, shlex, sys\n'
    'def menu(text):\n'
    '    root = []\n'
    '    stack = [("menu", root)]\n'
    '    for raw in text.splitlines():\n'
    '        line = raw.strip()\n'
    '        if line.startswith(("menuentry ", "submenu ")) and line.endswith("{"):\n'
    '            words = shlex.split(line[:-1])\n'
    '            marks = [index for index, word in enumerate(words[:-1]) if word in ("$menuentry_id_option", "--id")]\n'
    '            node = {"title": words[1], "id": words[marks[0] + 1] if marks else "", "children": [] if words[0] == "submenu" else None, "kernel": ""}\n'
    '            if stack[-1][0] == "menu":\n'
    '                stack[-1][1].append(node)\n'
    '            stack.append(("menu", node["children"]) if node["children"] is not None else ("entry", node))\n'
    '        elif line.endswith("{"):\n'
    '            stack.append(("other", None))\n'
    '        elif line == "}" and len(stack) > 1:\n'
    '            stack.pop()\n'
    '        elif stack[-1][0] == "entry":\n'
    '            found = re.match(r"linux(?:efi)?\\s+\\S*/vmlinuz-(\\S+)", line)\n'
    '            if found:\n'
    '                stack[-1][1]["kernel"] = found.group(1)\n'
    '    return root\n'
    'def resolve(entries, target):\n'
    '    node = None\n'
    '    for part in target.split(">"):\n'
    '        if node is not None:\n'
    '            if node["children"] is None:\n'
    '                return ""\n'
    '            entries = node["children"]\n'
    '        node = (entries[int(part)] if int(part) < len(entries) else None) if part.isdigit() else next((entry for entry in entries if part in (entry["id"], entry["title"])), None)\n'
    '        if node is None:\n'
    '            return ""\n'
    '    return node["kernel"]\n'
    'def installed(kernel):\n'
    '    return kernel if kernel and (pathlib.Path(sys.argv[3]) / ("vmlinuz-" + kernel)).is_file() else ""\n'
    'try:\n'
    '    config = pathlib.Path(sys.argv[1]).read_text()\n'
    '    environment = dict(line.split("=", 1) for line in pathlib.Path(sys.argv[2]).read_text(errors="replace").splitlines() if "=" in line and not line.startswith("#"))\n'
    '    lines = [" ".join(line.split()) for line in config.splitlines()]\n'
    '    defaults = [line for line in lines if line.startswith("set default=")]\n'
    '    standard = defaults == [\'set default="${next_entry}"\', \'set default="${saved_entry}"\'] and \'if [ "${next_entry}" ] ; then\' in lines and lines.index(\'if [ "${next_entry}" ] ; then\') + 1 == lines.index(defaults[0]) and lines[lines.index(defaults[1]) - 1] == "else"\n'
    '    entries = menu(config) if standard else []\n'
    '    saved = installed(resolve(entries, environment["saved_entry"])) if environment.get("saved_entry") else ""\n'
    '    once = environment.get("next_entry", "")\n'
    '    following = installed(resolve(entries, once)) if once else saved\n'
    '    print("nextBootKernel=" + (following if saved else ""))\n'
    '    print("savedBootKernel=" + saved)\n'
    'except Exception:\n'
    '    print("nextBootKernel=")\n'
    '    print("savedBootKernel=")\n'
)


REMOTE = r'''
import os, pathlib, shutil, subprocess, sys
settings = json.loads(SETTINGS)
environment = {**os.environ, 'DEBIAN_FRONTEND': 'noninteractive', 'LANG': 'C.UTF-8'}


def fail(code, detail):
    print('HOST_SYSTEM_FAILED ' + code + ' ' + detail, flush=True)
    sys.exit(1)


def run(arguments):
    try:
        child = subprocess.run(arguments, capture_output=True, text=True, env=environment)
    except OSError as error:
        fail('COMMAND_NOT_RUNNABLE', arguments[0] + ' ' + str(error))
    if child.returncode != 0:
        fail('COMMAND_FAILED', ' '.join(arguments) + ' exit=' + str(child.returncode) + ' ' + (child.stderr or child.stdout).strip()[-600:])
    return child.stdout


def boot_facts():
    output = run(['/usr/bin/python3', '-I', '-c', settings['bootReader'], *settings['bootPaths']])
    facts = dict(line.split('=', 1) for line in output.splitlines() if '=' in line)
    return facts.get('nextBootKernel', ''), facts.get('savedBootKernel', '')


def running_entry_path(running):
    namespace = {}
    exec(settings['bootReader'].split('try:\n')[0], namespace)
    entries = namespace['menu'](pathlib.Path(settings['bootPaths'][0]).read_text())
    for entry in entries:
        for child in entry['children'] or []:
            if entry['id'] and child['children'] is None and child['kernel'] == running and child['id'] and 'recovery' not in child['title']:
                return entry['id'] + '>' + child['id']
    for entry in entries:
        if entry['children'] is None and entry['kernel'] == running and entry['id'] and 'recovery' not in entry['title']:
            return entry['id']
    fail('RUNNING_KERNEL_NOT_IN_GRUB', running + ' has no GRUB entry in ' + settings['bootPaths'][0])


def system_tool(name):
    found = shutil.which(name, path='/usr/sbin:/usr/bin:/sbin:/bin')
    if found is None:
        fail('GRUB_TOOL_MISSING', name + ' is not in /usr/sbin, /usr/bin, /sbin or /bin')
    return found


def ensure_boot_pinned():
    running = run(['/usr/bin/uname', '-r']).strip()
    if boot_facts() == (running, running):
        print('HOST_SYSTEM_BOOT already ' + running, flush=True)
        return
    if not pathlib.Path(settings['bootPaths'][0]).is_file():
        fail('GRUB_NOT_FOUND', 'this host does not boot through GRUB at ' + settings['bootPaths'][0])
    update_grub, set_default, edit_environment = (system_tool(name) for name in ('update-grub', 'grub-set-default', 'grub-editenv'))
    pathlib.Path('/etc/default/grub.d').mkdir(exist_ok=True)
    pathlib.Path('/etc/default/grub.d/99-himawari-saved-default.cfg').write_text('GRUB_DEFAULT=saved\n')
    run([update_grub])
    run([set_default, running_entry_path(running)])
    run([edit_environment, settings['bootPaths'][1], 'unset', 'next_entry'])
    if boot_facts() != (running, running):
        fail('BOOT_NOT_PINNED', 'GRUB still would not start ' + running + ' on the next reboot')
    print('HOST_SYSTEM_BOOT pinned ' + running, flush=True)


if __name__ == '__main__':
    if os.getuid() != 0:
        fail('NOT_ROOT', str(os.getuid()))
    ensure_boot_pinned()
    print('HOST_SYSTEM_OK', flush=True)
'''


def remote_program():
    settings = {
        'bootReader': READ_NEXT_BOOT_KERNEL,
        'bootPaths': [GRUB_CONFIG, GRUB_ENVIRONMENT, BOOT_DIRECTORY],
    }
    return 'import json\nSETTINGS = ' + json.dumps(json.dumps(settings)) + '\n' + REMOTE


if __name__ == '__main__':
    sys.stdout.write(remote_program())
