import json
import subprocess
import sys


def main(docker, repositories, keep):
    def ask(*arguments):
        return subprocess.run([docker, *arguments], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=600)

    def listed(*arguments):
        answer = ask(*arguments)
        if answer.returncode:
            raise SystemExit('COMPUTERS_IMAGES_UNREADABLE ' + ' '.join(arguments[:2]) + ': ' + answer.stderr.strip()[:300])
        return answer.stdout.splitlines()

    def images():
        return [line.rsplit(' ', 1) for line in listed('image', 'ls', '--all', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}')]

    containers = listed('ps', '--all', '--no-trunc', '--quiet')
    used = {line for container in containers for line in ask('container', 'inspect', '--format', '{{.Image}}', container).stdout.splitlines()}
    needed = set(keep) | used
    for tag, image in images():
        if tag.rsplit(':', 1)[0] in repositories and not tag.endswith(':<none>') and image not in needed:
            ask('image', 'rm', '--no-prune', tag)
    fetched = sorted({image for tag, image in images() if tag.rsplit(':', 1)[0] in repositories and image not in needed})
    for image in json.loads('\n'.join(listed('image', 'inspect', *fetched))) if fetched else []:
        for reference in image.get('RepoDigests') or []:
            if reference.split('@')[0] in repositories:
                ask('image', 'rm', '--no-prune', reference)

    everything = images()
    names = sorted({image for _, image in everything})
    details = json.loads('\n'.join(listed('image', 'inspect', *names))) if names else []
    parents = {image['Id']: image.get('Parent', '') for image in details}
    wanted = needed | {image for tag, image in everything if tag != '<none>:<none>'}
    ancestry = set()
    for image in wanted:
        while image and image not in ancestry:
            ancestry.add(image)
            image = parents.get(image, '')

    left = {image for image in parents if image not in ancestry}
    found = len(left)
    progress = True
    while left and progress:
        gone = {image for image in left if ask('image', 'rm', '--no-prune', image).returncode == 0}
        progress = bool(gone)
        left -= gone
    print('COMPUTERS_IMAGES_PRUNED removed=%d left=%d kept=%d' % (found - len(left), len(left), len(ancestry & set(parents))))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2].split(','), [image for image in sys.argv[3:] if image])
