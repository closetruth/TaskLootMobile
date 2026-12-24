package com.taskloot.mobile;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 只监听 127.0.0.1:8765 的本地 HTTP 服务：
 *   GET  /                  -> WebView 界面
 *   GET  /poll              -> Via 网页锁脚本取走待发放滑动额度（带抖音 Origin 校验）
 *   GET  /api/state         -> 读取状态 JSON（需要 X-TaskLoot: 1）
 *   POST /api/state         -> 覆盖保存状态 JSON（需要 X-TaskLoot: 1；可选 X-TaskLoot-ResetToday: 1）
 */
public final class LocalServer {

    public static final int PORT = 8765;

    private static LocalServer instance;

    private final Context ctx;
    private final ServerSocket server;
    private final StateStore store;

    private static final Set<String> DOUYIN_ORIGINS = new HashSet<>(Arrays.asList(
            "https://www.douyin.com",
            "https://m.douyin.com"
    ));

    private static final Set<String> LOCAL_ORIGINS = new HashSet<>(Arrays.asList(
            "http://127.0.0.1:8765",
            "http://localhost:8765"
    ));

    private static final Set<String> SOUND_FILES = new HashSet<>(Arrays.asList(
            "slot_spin_a.wav", "slot_spin_b.wav", "slot_spin_c.wav",
            "reel_tick.wav", "reel_stop.wav", "slot_win.wav",
            "near_miss.wav", "near_miss_high.wav", "near_miss_low.wav",
            "suspense.wav"
    ));

    private LocalServer(Context context) throws IOException {
        ctx = context.getApplicationContext();
        store = StateStore.get(ctx);
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT), 32);
        Thread acceptThread = new Thread(this::acceptLoop, "taskloot-http");
        acceptThread.setDaemon(false);
        acceptThread.start();
    }

    public static synchronized void start(Context context) throws IOException {
        if (instance == null) {
            instance = new LocalServer(context);
        }
    }

    private void acceptLoop() {
        while (!server.isClosed()) {
            try {
                final Socket socket = server.accept();
                Thread t = new Thread(() -> handle(socket), "taskloot-http-conn");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                if (server.isClosed()) return;
            }
        }
    }

    private static String readLine(BufferedInputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int prev = -1;
        int c;
        while ((c = in.read()) != -1) {
            if (prev == '\r' && c == '\n') {
                byte[] bytes = buf.toByteArray();
                return new String(bytes, 0, Math.max(0, bytes.length - 1), StandardCharsets.UTF_8);
            }
            buf.write(c);
            prev = c;
            if (buf.size() > 16384) throw new IOException("header too long");
        }
        return null;
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(8000);
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                sendText(out, 400, "text/plain", "bad request");
                return;
            }
            String method = parts[0].toUpperCase(Locale.ROOT);
            String rawPath = parts[1];
            int q = rawPath.indexOf('?');
            String path = q >= 0 ? rawPath.substring(0, q) : rawPath;

            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    headers.put(line.substring(0, idx).trim().toLowerCase(Locale.ROOT),
                            line.substring(idx + 1).trim());
                }
            }
            int contentLength = 0;
            try {
                contentLength = Integer.parseInt(headers.getOrDefault("content-length", "0"));
            } catch (NumberFormatException ignored) {
            }
            if (contentLength < 0 || contentLength > 2 * 1024 * 1024) {
                sendText(out, 413, "text/plain", "too large");
                return;
            }
            byte[] body = new byte[contentLength];
            int read = 0;
            while (read < contentLength) {
                int n = in.read(body, read, contentLength - read);
                if (n < 0) break;
                read += n;
            }

            String origin = headers.get("origin");

            if ("OPTIONS".equals(method)) {
                if ("/poll".equals(path) && isAllowedOrigin(origin, DOUYIN_ORIGINS)) {
                    StringBuilder h = new StringBuilder();
                    if (origin != null) h.append("Access-Control-Allow-Origin: ").append(origin).append("\r\n");
                    h.append("Access-Control-Allow-Methods: GET, OPTIONS\r\n");
                    h.append("Access-Control-Allow-Headers: *\r\n");
                    if (origin != null) h.append("Vary: Origin\r\n");
                    send(out, 204, "text/plain", new byte[0], h.toString());
                } else if ("/api/state".equals(path) && isAllowedOrigin(origin, LOCAL_ORIGINS)) {
                    StringBuilder h = new StringBuilder();
                    if (origin != null) h.append("Access-Control-Allow-Origin: ").append(origin).append("\r\n");
                    h.append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
                    h.append("Access-Control-Allow-Headers: X-TaskLoot, X-TaskLoot-Force, X-TaskLoot-ResetToday, Content-Type\r\n");
                    if (origin != null) h.append("Vary: Origin\r\n");
                    send(out, 204, "text/plain", new byte[0], h.toString());
                } else {
                    sendText(out, 403, "text/plain", "forbidden origin");
                }
                return;
            }

            if ("/poll".equals(path)) {
                if (!"GET".equals(method)) {
                    sendText(out, 405, "text/plain", "method not allowed");
                    return;
                }
                if (origin != null && !DOUYIN_ORIGINS.contains(origin)) {
                    sendText(out, 403, "text/plain", "forbidden origin");
                    return;
                }
                // 默认只用内置浏览器扣额度；设置里开启 Via 模式后才允许外部取走
                int pending = store.isViaPollEnabled() ? store.pollPending() : 0;
                String extra = origin != null
                        ? "Access-Control-Allow-Origin: " + origin + "\r\nVary: Origin\r\n"
                        : "";
                sendText(out, 200, "application/json; charset=utf-8",
                        "{\"pending\":" + pending + "}", extra);
                return;
            }

            if ("/api/state".equals(path)) {
                if (!"1".equals(headers.get("x-taskloot"))) {
                    sendText(out, 403, "text/plain", "missing x-taskloot header");
                    return;
                }
                if (origin != null && !LOCAL_ORIGINS.contains(origin)) {
                    sendText(out, 403, "text/plain", "forbidden origin");
                    return;
                }
                String cors = origin != null
                        ? "Access-Control-Allow-Origin: " + origin + "\r\nVary: Origin\r\n"
                        : "";
                if ("GET".equals(method)) {
                    sendText(out, 200, "application/json; charset=utf-8", store.getState(), cors);
                    return;
                }
                if ("POST".equals(method)) {
                    try {
                        String raw = new String(body, 0, read, StandardCharsets.UTF_8);
                        boolean force = "1".equals(headers.get("x-taskloot-force"));
                        boolean resetToday = "1".equals(headers.get("x-taskloot-resettoday"));
                        store.saveState(raw, force, resetToday);
                        sendText(out, 200, "application/json; charset=utf-8", "{\"ok\":true}", cors);
                    } catch (Exception e) {
                        sendText(out, 400, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"bad json\"}", cors);
                    }
                    return;
                }
                sendText(out, 405, "text/plain", "method not allowed");
                return;
            }

            if ("GET".equals(method)) {
                serveStatic(out, path);
            } else {
                sendText(out, 404, "text/plain", "not found");
            }
        } catch (Exception ignored) {
        }
    }

    private static boolean isAllowedOrigin(String origin, Set<String> allowed) {
        return origin != null && allowed.contains(origin);
    }

    private void serveStatic(OutputStream out, String path) throws IOException {
        String asset;
        String type;
        String cache = "Cache-Control: no-store\r\n";
        if (path.startsWith("/sounds/")) {
            String name = path.substring("/sounds/".length());
            if (!SOUND_FILES.contains(name)) {
                sendText(out, 404, "text/plain", "not found");
                return;
            }
            asset = "www/sounds/" + name;
            type = "audio/wav";
            cache = "Cache-Control: public, max-age=86400\r\n";
        } else {
            switch (path) {
                case "/":
                case "/index.html":
                    asset = "www/index.html";
                    type = "text/html; charset=utf-8";
                    break;
                case "/style.css":
                    asset = "www/style.css";
                    type = "text/css; charset=utf-8";
                    break;
                case "/config.js":
                    asset = "www/config.js";
                    type = "application/javascript; charset=utf-8";
                    break;
                case "/app.js":
                    asset = "www/app.js";
                    type = "application/javascript; charset=utf-8";
                    break;
                case "/favicon.ico":
                    send(out, 204, "text/plain", new byte[0], "");
                    return;
                default:
                    sendText(out, 404, "text/plain", "not found");
                    return;
            }
        }
        AssetManager am = ctx.getAssets();
        try (InputStream is = am.open(asset)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            send(out, 200, type, bos.toByteArray(), cache);
        } catch (IOException e) {
            sendText(out, 404, "text/plain", "not found");
        }
    }

    private static void sendText(OutputStream out, int code, String type, String text) throws IOException {
        sendText(out, code, type, text, "");
    }

    private static void sendText(OutputStream out, int code, String type, String text, String extraHeaders)
            throws IOException {
        send(out, code, type, text.getBytes(StandardCharsets.UTF_8), extraHeaders);
    }

    private static void send(OutputStream out, int code, String type, byte[] body, String extraHeaders)
            throws IOException {
        String reason;
        switch (code) {
            case 200: reason = "OK"; break;
            case 204: reason = "No Content"; break;
            case 400: reason = "Bad Request"; break;
            case 403: reason = "Forbidden"; break;
            case 404: reason = "Not Found"; break;
            case 405: reason = "Method Not Allowed"; break;
            case 413: reason = "Payload Too Large"; break;
            default: reason = "Error"; break;
        }
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        sb.append("Content-Type: ").append(type).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        sb.append("Connection: close\r\n");
        sb.append(extraHeaders);
        sb.append("\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }
}
