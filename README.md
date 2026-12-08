# ChessLens

ChessLens turns a Chess.com game into a move-by-move chess lesson. It runs entirely in the browser: Stockfish analyses every position, the app grades your moves, draws the tactical arrows, and a coach explains the turning points.

## Features

- **Chess.com game lookup** using the public Chess.com API
- **Stockfish 16** analysis in a Web Worker, with a local fallback engine
- **Move grading** from Brilliant to Blunder, plus accuracy and key moments
- **Interactive board** with legal-move highlights, best-move arrows, eval bar and move list
- **AI coach** via Gemini for personalised notes per position
- **Local voice narration** with Kokoro TTS (Heart and Onyx)
- **Sample game** included, so you can try it without an account

## Run it

On Windows, double-click `start.bat`. It starts a local server with the COOP/COEP headers Kokoro needs for multithreaded WASM and opens the app in your browser.

On other systems, serve this folder over HTTP with those same headers:

```bash
python3 - <<'PY'
import functools, http.server

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        super().end_headers()

http.server.ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
PY
```

Then open <http://127.0.0.1:8000/>. Opening `index.html` directly with `file://` will not work.

The first voice use downloads roughly 100 MB of Kokoro model files; they are cached on the device afterwards.

## Configuration

- Gemini coaching is optional. `config.js` ships with an empty key. Add your own Gemini API key there for local use, but do not commit a real key. Without one, ChessLens uses its on-device coach.
- For a public deployment, proxy Gemini requests through a small server so the key stays private.
- Stockfish 16, chess.js and Kokoro are loaded from public CDNs.
- Analysis is client-side. Reviewed games are fetched from Chess.com's public API.

## Credits

- [Stockfish 16 via stockfish.js](https://github.com/nmrugg/stockfish.js) (GPLv3)
- [chess.js](https://github.com/jhlywa/chess.js)
- [Kokoro-82M ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) through [kokoro-js](https://github.com/hexgrad/kokoro)
- Chess.com public API

This is an independent project and is not affiliated with Chess.com.
