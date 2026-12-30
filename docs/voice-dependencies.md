# Voice component dependencies

The downloadable `voice` component is separate from the Ondra app and is started as its own process. Ondra's helpers in it are under the MIT license. The libraries next to them keep their own licenses: each Python package carries its notice in its `dist-info` folder.

Some of the media libraries are copyleft. The full texts are in the `licenses` folder of the component.

| Files | License | Source |
|---|---|---|
| `transport/av/.dylibs/libx264*` | GPL-2.0-or-later, conveyed under GPL-3.0 | [x264](https://code.videolan.org/videolan/x264) |
| `transport/av/.dylibs/libx265*` | GPL-2.0-or-later, conveyed under GPL-3.0 | [x265](https://bitbucket.org/multicoreware/x265_git) |
| `transport/av/.dylibs/libav*`, `libsw*` | FFmpeg built with the two above: GPL-3.0 | [FFmpeg](https://ffmpeg.org/download.html), build recipe and pinned sources in [pyav-ffmpeg](https://github.com/PyAV-Org/pyav-ffmpeg), wheel [PyAV 19.1.0](https://pypi.org/project/av/19.1.0/) |
| `python/…/cv2/.dylibs/libav*`, `libsw*` | LGPL-2.1-or-later | [FFmpeg](https://ffmpeg.org/download.html), build recipe in [opencv-python](https://github.com/opencv/opencv-python) |
| `telegram/ntgcalls*`, `telegram/pytgcalls` | LGPL-3.0 | See [Telegram dependencies](telegram-dependencies.md) |

These are the unmodified binaries of the published wheels, only signed again for macOS. You may replace any of them in the component folder with your own build. If a source link stops working, open an issue on this repo and we will provide the matching source.

The speech models are not in the component. The app downloads them from their publishers, listed in [Voice and video calls](calls.md#the-voice-component).
