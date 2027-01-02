import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


host_system = load('host_system', 'host-system.py')
embedding_artifact = load('embedding_artifact_check', 'embedding-artifact-check.py')


class LocalEmbeddingArtifactTest(unittest.TestCase):
    TAG = '[P3-1]'
    MODEL = 'jina-embeddings-v5-text-small-retrieval-int8'

    def install(self, root):
        state = root / 'state'
        state.mkdir()
        staging = root / 'staging'
        staging.mkdir()
        files = {}
        for name, content in (('model.onnx', b'weights'), ('tokenizer.json', b'{}'), ('tokenizer_config.json', b'{"a":1}')):
            (staging / name).write_bytes(content)
            files[name] = embedding_artifact.digest(staging / name)
        manifest = (json.dumps({'schema': 'himawari-embedding-artifact.v1', 'model': self.MODEL, 'dimensions': 1024, 'files': files}) + '\n').encode()
        (staging / 'manifest.json').write_bytes(manifest)
        sha = embedding_artifact.digest(staging / 'manifest.json')
        target = state / 'models' / self.MODEL / sha
        target.parent.mkdir(parents=True)
        staging.rename(target)
        return state, target, sha

    def test_a_complete_copy_passes_and_each_kind_of_damage_is_named(self):
        with tempfile.TemporaryDirectory() as directory:
            state, target, sha = self.install(Path(directory))
            self.assertIsNone(embedding_artifact.problem(str(state), self.MODEL, sha, '1024'))
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, 'e' * 64, '1024'), 'missing')
            self.assertEqual(embedding_artifact.problem(str(state), '../escape', sha, '1024'), 'target-invalid')
            (target / 'tokenizer_config.json').write_bytes(b'{}')
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, sha, '1024'), 'file-digest:tokenizer_config.json')
            (target / 'tokenizer_config.json').unlink()
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, sha, '1024'), 'missing-file:tokenizer_config.json')

    def test_p3_1_a_copy_the_service_would_refuse_is_refused_before_the_release(self):
        with tempfile.TemporaryDirectory() as directory:
            state, target, sha = self.install(Path(directory))
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, sha, '768'), 'manifest-dimensions')
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, sha, 'x'), 'target-invalid')
            manifest = json.loads((target / 'manifest.json').read_text())
            (target / 'extra.bin').write_bytes(b'x')
            manifest['files']['extra.bin'] = embedding_artifact.digest(target / 'extra.bin')
            (target / 'manifest.json').write_text(json.dumps(manifest) + '\n')
            extra_sha = embedding_artifact.digest(target / 'manifest.json')
            renamed = target.parent / extra_sha
            target.rename(renamed)
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, extra_sha, '1024'), 'manifest-shape')

    def test_p3_1_a_manifest_digest_that_is_not_hex_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            state, target, sha = self.install(Path(directory))
            manifest = json.loads((target / 'manifest.json').read_text())
            manifest['files']['model.onnx'] = 'Z' * 64
            (target / 'manifest.json').write_text(json.dumps(manifest) + '\n')
            changed = embedding_artifact.digest(target / 'manifest.json')
            target.rename(target.parent / changed)
            self.assertEqual(embedding_artifact.problem(str(state), self.MODEL, changed, '1024'), 'manifest-shape')

    def test_a_model_directory_reached_through_a_link_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            state, target, sha = self.install(Path(directory))
            linked = Path(directory) / 'linked'
            linked.mkdir()
            (linked / 'models').symlink_to(state / 'models')
            self.assertEqual(embedding_artifact.problem(str(linked), self.MODEL, sha, '1024'), 'symlink')


class NextBootTest(unittest.TestCase):
    TAG = '[I-83]'

    UUID = '9a3e62be-0000-4000-8000-000000000001'
    ADVANCED = 'gnulinux-advanced-' + UUID

    def entry_id(self, kernel, kind='advanced'):
        return 'gnulinux-' + kernel + '-' + kind + '-' + self.UUID

    PRODUCTION_HEADER = [
        'if [ -s $prefix/grubenv ]; then', '  set have_grubenv=true', '  load_env', 'fi',
        'if [ "${initrdfail}" = 2 ]; then', '   set initrdfail=', 'elif [ "${initrdfail}" = 1 ]; then',
        '   set next_entry="${prev_entry}"', '   set prev_entry=', '   save_env prev_entry', '   if [ "${next_entry}" ]; then',
        '      set initrdfail=2', '   fi', '   save_env initrdfail', 'fi',
        'if [ "${next_entry}" ] ; then', '   set default="${next_entry}"', '   set next_entry=', '   save_env next_entry', '   set boot_once=true', 'else',
        '   set default="${saved_entry}"', 'fi',
        'if [ x"${feature_menuentry_id}" = xy ]; then', '  menuentry_id_option="--id"', 'else', '  menuentry_id_option=""', 'fi',
        'export menuentry_id_option',
        'if [ "${prev_saved_entry}" ]; then', '  set saved_entry="${prev_saved_entry}"', '  save_env saved_entry', '  set prev_saved_entry=', '  save_env prev_saved_entry', '  set boot_once=true', 'fi',
        'function savedefault {', '  if [ -z "${boot_once}" ]; then', '    saved_entry="${chosen}"', '    save_env saved_entry', '  fi', '}']

    def grub_config(self, default='${saved_entry}', linux='linux', boot='/boot', header=None):
        def entry(title, ident, kernel, indent):
            return [indent + "menuentry '" + title + "' --class ubuntu --class gnu-linux --class gnu --class os $menuentry_id_option '" + ident + "' {",
                    indent + '\trecordfail', indent + '\tload_video', indent + "\tif [ x$grub_platform = xxen ]; then insmod xzio; insmod lzopio; fi",
                    indent + '\t' + linux + '\t' + boot + '/vmlinuz-' + kernel + ' root=UUID=' + self.UUID + ' ro console=tty1 console=ttyS0',
                    indent + '\tinitrd\t/boot/initrd.img-' + kernel, indent + '}']
        if header is None:
            lines = ['if [ -s $prefix/grubenv ]; then', '  set have_grubenv=true', '  load_env', 'fi',
                     'if [ "${next_entry}" ] ; then', '   set default="${next_entry}"', '   set next_entry=', '   save_env next_entry', '   set boot_once=true', 'else', '   set default="' + default + '"', 'fi',
                     'function savedefault {', '  if [ -z "${boot_once}" ]; then', '    saved_entry="${chosen}"', '    save_env saved_entry', '  fi', '}']
        else:
            lines = list(header)
        lines += entry('Ubuntu', 'gnulinux-simple-' + self.UUID, '6.8.0-147-generic', '')
        lines.append("submenu 'Advanced options for Ubuntu' $menuentry_id_option '" + self.ADVANCED + "' {")
        for kernel in ('6.8.0-147-generic', '6.8.0-142-generic'):
            lines += entry('Ubuntu, with Linux ' + kernel, self.entry_id(kernel), kernel, '\t')
            lines += entry('Ubuntu, with Linux ' + kernel + ' (recovery mode)', self.entry_id(kernel, 'recovery'), kernel, '\t')
        lines.append('}')
        lines += ["menuentry 'UEFI Firmware Settings' $menuentry_id_option 'uefi-firmware' {", '\tfwsetup', '}']
        return '\n'.join(lines) + '\n'

    def next_boot(self, config=None, kernels=('6.8.0-147-generic', '6.8.0-142-generic'), environment=True, **values):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'grub.cfg').write_text(self.grub_config() if config is None else config)
            if environment:
                block = '# GRUB Environment Block\n' + ''.join(key + '=' + value + '\n' for key, value in values.items())
                (root / 'grubenv').write_text(block + '#' * (1024 - len(block)))
            for kernel in kernels:
                (root / ('vmlinuz-' + kernel)).write_bytes(b'k')
            output = subprocess.run(['python3', '-I', '-c', host_system.READ_NEXT_BOOT_KERNEL, str(root / 'grub.cfg'), str(root / 'grubenv'), str(root)], capture_output=True, text=True, check=True).stdout
            facts = dict(line.split('=', 1) for line in output.splitlines())
            return (facts['nextBootKernel'], facts['savedBootKernel'])

    def test_saved_entry_pointing_at_the_newer_kernel_gives_that_kernel(self):
        self.assertEqual(self.next_boot(saved_entry=self.ADVANCED + '>' + self.entry_id('6.8.0-147-generic')), ('6.8.0-147-generic',) * 2)

    def test_one_time_next_entry_wins_over_saved_entry(self):
        saved = self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')
        self.assertEqual(self.next_boot(saved_entry=saved, next_entry=self.ADVANCED + '>' + self.entry_id('6.8.0-147-generic')), ('6.8.0-147-generic', '6.8.0-142-generic'))
        self.assertEqual(self.next_boot(saved_entry=saved, next_entry=''), ('6.8.0-142-generic', '6.8.0-142-generic'))
        self.assertEqual(self.next_boot(saved_entry=saved, next_entry='uefi-firmware'), ('', '6.8.0-142-generic'))

    def test_a_one_time_entry_does_not_hide_the_saved_entry(self):
        once = self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')
        self.assertEqual(self.next_boot(saved_entry=self.ADVANCED + '>' + self.entry_id('6.8.0-147-generic'), next_entry=once), ('6.8.0-142-generic', '6.8.0-147-generic'))
        self.assertEqual(self.next_boot(next_entry=once), ('', ''))

    def test_entries_can_be_named_by_number_title_or_id(self):
        self.assertEqual(self.next_boot(saved_entry='0'), ('6.8.0-147-generic',) * 2)
        self.assertEqual(self.next_boot(saved_entry='1>2'), ('6.8.0-142-generic',) * 2)
        self.assertEqual(self.next_boot(saved_entry='Advanced options for Ubuntu>Ubuntu, with Linux 6.8.0-142-generic'), ('6.8.0-142-generic',) * 2)
        self.assertEqual(self.next_boot(saved_entry='gnulinux-simple-' + self.UUID), ('6.8.0-147-generic',) * 2)

    def test_the_header_read_from_the_production_grub_cfg_on_november_8_passes(self):
        saved = self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')
        config = self.grub_config(header=self.PRODUCTION_HEADER)
        self.assertEqual(self.next_boot(config=config, saved_entry=saved), ('6.8.0-142-generic',) * 2)
        self.assertEqual(self.next_boot(config=config, saved_entry=self.ADVANCED + '>' + self.entry_id('6.8.0-147-generic')), ('6.8.0-147-generic',) * 2)

    def test_grub_not_booting_the_saved_entry_gives_no_answer(self):
        self.assertEqual(self.next_boot(config=self.grub_config(default='0'), saved_entry=self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')), ('', ''))

    def test_efi_loader_and_a_separate_boot_partition_are_understood(self):
        saved = self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')
        self.assertEqual(self.next_boot(config=self.grub_config(linux='linuxefi'), saved_entry=saved), ('6.8.0-142-generic',) * 2)
        self.assertEqual(self.next_boot(config=self.grub_config(boot=''), saved_entry=saved), ('6.8.0-142-generic',) * 2)

    def test_a_later_default_overrides_the_saved_entry(self):
        saved = self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')
        self.assertEqual(self.next_boot(config=self.grub_config() + 'set default="0"\n', saved_entry=saved), ('', ''))
        self.assertEqual(self.next_boot(config=self.grub_config() + '# set default="0"\n', saved_entry=saved), ('6.8.0-142-generic',) * 2)
        self.assertEqual(self.next_boot(config='if false; then\n  set default="0"\nfi\n' + self.grub_config(), saved_entry=saved), ('', ''))
        self.assertEqual(self.next_boot(config=self.grub_config() + 'set  default="0"\n', saved_entry=saved), ('', ''))
        swapped = self.grub_config().replace('set default="${next_entry}"', 'X').replace('set default="${saved_entry}"', 'set default="${next_entry}"').replace('X', 'set default="${saved_entry}"')
        self.assertEqual(self.next_boot(config=swapped, saved_entry=saved), ('', ''))
        self.assertEqual(self.next_boot(config=self.grub_config().replace('   set boot_once=true\nelse\n', '   set boot_once=true\nfi\n'), saved_entry=saved), ('', ''))
        self.assertEqual(self.next_boot(config=self.grub_config().replace('$menuentry_id_option', '--id'), saved_entry=saved), ('6.8.0-142-generic',) * 2)

    def test_entries_that_do_not_boot_an_installed_kernel_give_no_answer(self):
        saved = self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic')
        self.assertEqual(self.next_boot(kernels=('6.8.0-147-generic',), saved_entry=saved), ('', ''))
        self.assertEqual(self.next_boot(saved_entry=self.ADVANCED), ('', ''))
        self.assertEqual(self.next_boot(saved_entry='uefi-firmware'), ('', ''))
        self.assertEqual(self.next_boot(saved_entry=self.ADVANCED + '>' + self.entry_id('6.8.0-150-generic')), ('', ''))
        self.assertEqual(self.next_boot(saved_entry='9'), ('', ''))
        self.assertEqual(self.next_boot(saved_entry='0>0'), ('', ''))
        self.assertEqual(self.next_boot(), ('', ''))
        self.assertEqual(self.next_boot(environment=False), ('', ''))


class HostSystemBootTest(unittest.TestCase):
    TAG = NextBootTest.TAG
    UUID, ADVANCED = NextBootTest.UUID, NextBootTest.ADVANCED
    entry_id, grub_config, next_boot = NextBootTest.entry_id, NextBootTest.grub_config, NextBootTest.next_boot

    def remote(self, root):
        namespace = {'__name__': 'host_system_fixture'}
        exec(compile(host_system.remote_program(), 'host-system-remote', 'exec'), namespace)
        namespace['settings']['bootPaths'] = [str(root / 'grub.cfg'), str(root / 'grubenv'), str(root)]
        return namespace

    def test_pinning_picks_the_running_kernel_by_its_versioned_entry_not_the_simple_or_recovery_one(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'grub.cfg').write_text(self.grub_config())
            path = self.remote(root)['running_entry_path']('6.8.0-142-generic')
        self.assertEqual(path, self.ADVANCED + '>' + self.entry_id('6.8.0-142-generic'))
        self.assertEqual(self.next_boot(saved_entry=path), ('6.8.0-142-generic',) * 2)

    def test_pinning_refuses_a_kernel_grub_does_not_list(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'grub.cfg').write_text(self.grub_config())
            output = io.StringIO()
            with contextlib.redirect_stdout(output), self.assertRaises(SystemExit):
                self.remote(root)['running_entry_path']('7.0.0-1013-oracle')
        self.assertIn('HOST_SYSTEM_FAILED RUNNING_KERNEL_NOT_IN_GRUB', output.getvalue())

    def test_grub_tools_are_found_in_sbin_where_ubuntu_installs_them(self):
        namespace = self.remote(Path('/nonexistent'))
        with mock.patch.object(namespace['shutil'], 'which', side_effect=lambda name, path: '/usr/sbin/' + name if path.split(':')[0] == '/usr/sbin' else None):
            self.assertEqual(namespace['system_tool']('grub-set-default'), '/usr/sbin/grub-set-default')

    def test_a_missing_grub_tool_or_binary_is_reported_as_a_host_system_failure_not_a_traceback(self):
        namespace = self.remote(Path('/nonexistent'))
        output = io.StringIO()
        with contextlib.redirect_stdout(output), mock.patch.object(namespace['shutil'], 'which', return_value=None), self.assertRaises(SystemExit):
            namespace['system_tool']('grub-set-default')
        with contextlib.redirect_stdout(output), self.assertRaises(SystemExit):
            namespace['run'](['/nonexistent/grub-set-default'])
        self.assertIn('HOST_SYSTEM_FAILED GRUB_TOOL_MISSING grub-set-default', output.getvalue())
        self.assertIn('HOST_SYSTEM_FAILED COMMAND_NOT_RUNNABLE /nonexistent/grub-set-default', output.getvalue())

    def test_the_remote_program_takes_the_boot_reader_the_deploy_uses(self):
        settings = self.remote(Path('/nonexistent'))['settings']
        self.assertEqual(set(settings), {'bootReader', 'bootPaths'})
        self.assertEqual(settings['bootReader'], host_system.READ_NEXT_BOOT_KERNEL)


if __name__ == '__main__':
    unittest.main()
