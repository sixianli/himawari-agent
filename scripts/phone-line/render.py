import ipaddress
import json
import os
import re
import sys

PRIVATE_NETWORKS = ('127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')
ACCOUNT = re.compile(r'(?P<user>[A-Za-z0-9._+-]{1,128}):(?P<password>[!-~]{1,128})@(?P<domain>[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?)(?:/(?P<practice>[A-Za-z0-9._+-]{1,128}))?')


def refuse(code):
    raise SystemExit('PHONE_LINE_REFUSED ' + code)


def account_of(text):
    found = ACCOUNT.fullmatch(text)
    if not found or '\\' in found['password']:
        refuse('ACCOUNT_INVALID')
    return found.groupdict()


def section(name, *lines):
    return '\n'.join(['[' + name + ']', *(key + '=' + str(value) for key, value in lines), ''])


def files(settings, account, public_address, ari_password):
    sip, sound = settings['sip'], settings['sound']
    server, user = 'sip:' + account['domain'], account['user']
    calling = (('type', 'endpoint'), ('transport', 'udp'), ('context', 'incoming'), ('disallow', 'all'), ('allow', 'ulaw,alaw'), ('outbound_auth', 'line-account'), ('from_user', user), ('from_domain', account['domain'].split(':')[0]), ('direct_media', 'no'), ('rtp_symmetric', 'yes'), ('force_rport', 'yes'), ('rewrite_contact', 'yes'))
    practice = [] if account['practice'] is None else [
        section('practice', ('type', 'aor'), ('contact', 'sip:' + account['practice'] + '@' + account['domain'])),
        section('practice', *calling, ('aors', 'practice')),
    ]
    return {
        'asterisk.conf': '\n'.join([
            section('directories', ('astetcdir', '/etc/asterisk'), ('astmoddir', '/opt/asterisk/lib/asterisk/modules'), ('astvarlibdir', '/var/lib/asterisk'), ('astdatadir', '/var/lib/asterisk'), ('astdbdir', '/run/asterisk'), ('astspooldir', '/run/asterisk'), ('astrundir', '/run/asterisk'), ('astlogdir', '/run/asterisk')),
            section('options', ('hideconnect', 'yes'), ('live_dangerously', 'no'), ('nocolor', 'yes')),
        ]),
        'logger.conf': section('general', ('appendhostname', 'no')) + '\n' + section('logfiles', ('console', 'warning,error')),
        'modules.conf': section('modules', ('autoload', 'yes')),
        'http.conf': section('general', ('enabled', 'yes'), ('bindaddr', '127.0.0.1'), ('bindport', settings['port'])),
        'ari.conf': section('general', ('enabled', 'yes')) + '\n' + section(settings['user'], ('type', 'user'), ('password', ari_password)),
        'chan_websocket.conf': section('global', ('control_message_format', 'json')),
        'rtp.conf': section('general', ('rtpstart', sound['firstPort']), ('rtpend', sound['lastPort'])),
        'extensions.conf': '\n'.join(['[incoming]', 'exten => _[+0-9a-zA-Z].,1,Set(TALK_DETECT(set)=' + str(settings['incoming']['quietMs']) + ')', 'same => n,Stasis(' + settings['incoming']['app'] + ')', 'same => n,Hangup(20)', '']),
        'pjsip.conf': '\n'.join([
            section('global', ('type', 'global'), ('user_agent', 'Asterisk'), ('keep_alive_interval', sip['keepAliveSeconds'])),
            section('udp', ('type', 'transport'), ('protocol', 'udp'), ('bind', '0.0.0.0:' + str(sip['port'])), *(('local_net', network) for network in PRIVATE_NETWORKS), ('external_media_address', public_address), ('external_signaling_address', public_address)),
            section('line-account', ('type', 'auth'), ('auth_type', 'userpass'), ('username', user), ('password', account['password'].replace(';', '\\;'))),
            section('line-registration', ('type', 'registration'), ('transport', 'udp'), ('outbound_auth', 'line-account'), ('server_uri', server), ('client_uri', 'sip:' + user + '@' + account['domain']), ('contact_user', user), ('line', 'yes'), ('endpoint', 'line'), ('expiration', sip['expiresSeconds']), ('retry_interval', sip['retrySeconds']), ('forbidden_retry_interval', sip['refusedRetrySeconds']), ('auth_rejection_permanent', 'no'), ('max_retries', 4294967295)),
            section('line', ('type', 'aor'), ('contact', server), ('qualify_frequency', sip['keepAliveSeconds'])),
            section('line', *calling, ('aors', 'line')),
            section('line', ('type', 'identify'), ('endpoint', 'line'), ('match', account['domain'].split(':')[0])),
            *practice,
        ]),
    }


def unit(settings, image):
    host = settings['host']
    run = ['/usr/bin/docker', 'run', '--rm', '--name', host['container'], '--network', 'host', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', host['memory'], '--log-driver', 'none', '--tmpfs', '/run/asterisk', '--volume', host['configDirectory'] + ':/etc/asterisk:ro', image]
    return '\n'.join([
        '[Unit]',
        'Description=Himawari phone line (Asterisk)',
        'After=docker.service network-online.target',
        'Wants=network-online.target',
        'Requires=docker.service',
        '',
        '[Service]',
        'Type=exec',
        'ExecStartPre=-/usr/bin/docker rm --force ' + host['container'],
        'ExecStart=' + ' '.join(run),
        'ExecStop=/usr/bin/docker stop ' + host['container'],
        'Restart=always',
        'RestartSec=5s',
        'StandardOutput=journal',
        'StandardError=journal',
        'SyslogIdentifier=himawari-phone-line',
        '',
        '[Install]',
        'WantedBy=multi-user.target',
        '',
    ])


def main():
    settings_path, public_address, image, out = sys.argv[1:5]
    with open(settings_path) as handle:
        settings = json.load(handle)
    account = account_of(sys.stdin.readline().rstrip('\r\n'))
    ari_password = sys.stdin.readline().rstrip('\r\n')
    if not re.fullmatch(r'[0-9a-f]{64}', ari_password):
        refuse('PASSWORD_INVALID')
    try:
        ipaddress.IPv4Address(public_address)
    except ValueError:
        refuse('PUBLIC_ADDRESS_INVALID')
    if not re.fullmatch(r'sha256:[0-9a-f]{64}', image):
        refuse('IMAGE_INVALID')
    os.umask(0o077)
    config = os.path.join(out, 'config')
    os.mkdir(config)
    with open(os.path.join(out, settings['host']['service']), 'w') as handle:
        handle.write(unit(settings, image))
    for name, text in files(settings, account, public_address, ari_password).items():
        with open(os.path.join(config, name), 'w') as handle:
            handle.write(text)


main()
