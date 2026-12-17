# Telegram call dependencies

The optional Telegram call integration uses replaceable libraries inside the voice component’s `telegram` directory. Keep their license and distribution metadata with the libraries. Pinning and artifact hashes for Apple silicon and CPython 3.13 live in `scripts/telegram-calls.txt`.

- [PyTgCalls 3.0.1](https://pypi.org/project/py-tgcalls/3.0.1/) and [NTgCalls 3.0.7](https://pypi.org/project/ntgcalls/3.0.7/) are provided by the PyTgCalls project. See [PyTgCalls source](https://github.com/pytgcalls/pytgcalls) and [NTgCalls source](https://github.com/pytgcalls/ntgcalls) for library code and license details. The packages include LGPL notices. Users may replace these libraries according to their licenses.
- [Telethon](https://pypi.org/project/Telethon/1.46.0/), [pyaes](https://pypi.org/project/pyaes/1.6.1/), [rsa](https://pypi.org/project/rsa/4.9.1/), [pyasn1](https://pypi.org/project/pyasn1/0.6.3/) and [deprecation](https://pypi.org/project/deprecation/2.1.0/) carry their own notices.

For a local build, provide your replacement library directory to `scripts/prepare-voice.sh` as the fourth argument. The script signs the native binary and runs tests in the resulting component. For distribution, review the applicable source, notice, signing and Telegram developer requirements.
