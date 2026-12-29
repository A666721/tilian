package com.tilian.app;

import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.ValueCallback;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.WebViewAssetLoader;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 题炼 Android 壳：一个全屏 WebView 加载打包在 assets/www 下的离线应用。
 * 关键点：
 *  1. 用 WebViewAssetLoader 把本地资源映射到 https://appassets.androidplatform.net/assets/www/，
 *     保证 IndexedDB / localStorage 在安全来源下可用；
 *  2. onShowFileChooser 打开系统文件选择器，让网页里的 <input type="file"> 能选 HTML 题库；
 *  3. 返回键优先走网页历史（hash 路由），到头了再退出；
 *  4. 局域网同步桥（TilianNative.sync*）：同一 Wi-Fi 下两台设备直传刷题进度，
 *     只用本机临时 HTTP 服务 + UDP 广播发现，不访问外网。云同步接口在前端 sync.js 预留。
 */
public class MainActivity extends Activity {

    private static final int REQ_FILE_CHOOSER = 1001;
    private static final String START_URL = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final String PREFS = "tilian";
    private static final String KEY_THEME = "theme";

    /** 局域网发现：固定 UDP 端口 + 约定报文（同一局域网内只有装题炼的设备会应答） */
    private static final int SYNC_DISCOVERY_PORT = 8799;
    private static final String SYNC_DISCOVER_REQ = "TILIAN_DISCOVER_V1";
    private static final String SYNC_PEER_PREFIX = "TILIAN_PEER_V1|";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private WebViewAssetLoader assetLoader;

    private volatile boolean syncRunning = false;
    private ServerSocket syncServerSocket;
    private DatagramSocket syncUdpSocket;
    private File syncShareFile;
    private File syncIncomingFile;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
        syncIncomingFile = new File(getFilesDir(), "sync-incoming.snapshot");
        webView = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        // 启动时优先用上次前端同步过来的背景（纯黑 / 纯白）；还没有记录时按系统深浅色。
        // 页面加载后由前端「背景设置」（纯白 / 纯黑 / 跟随系统）接管。
        String savedTheme = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_THEME, null);
        applyShellTheme(savedTheme != null ? "dark".equals(savedTheme) : systemDark());

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        // 保留 true：系统文件选择器返回 content:// 形式的 HTML 题库，WebView 需要读取它
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        WebView.setWebContentsDebuggingEnabled(true);

        assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                // 局域网同步接收的临时快照（应用私有目录），供网页 fetch('/__sync/incoming.snapshot') 同源读取
                .addPathHandler("/__sync/", path -> {
                    if (path != null && path.startsWith("incoming.snapshot")
                            && syncIncomingFile != null && syncIncomingFile.exists()) {
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Cache-Control", "no-store");
                        try {
                            return new WebResourceResponse("application/json", "utf-8", 200, "OK",
                                    headers, new FileInputStream(syncIncomingFile));
                        } catch (Exception ignored) {
                        }
                    }
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                            headers, new ByteArrayInputStream(new byte[0]));
                })
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse res = assetLoader.shouldInterceptRequest(request.getUrl());
                if (res != null) return res;
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("appassets.androidplatform.net".equals(uri.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        webView.addJavascriptInterface(new ThemeBridge(), "TilianNative");

        webView.loadUrl(START_URL);
    }

    private boolean systemDark() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    /** 状态栏 / 导航栏 / WebView 底色跟着网页背景走：纯黑 or 纯白 */
    private void applyShellTheme(boolean dark) {
        int color = dark ? Color.BLACK : Color.WHITE;
        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        View decor = window.getDecorView();
        int flags = decor.getSystemUiVisibility();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            else flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (dark) flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            else flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        decor.setSystemUiVisibility(flags);
        if (webView != null) webView.setBackgroundColor(color);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // 系统深浅色切换后，若网页当前是「跟随系统」就让它重新套一次主题
        if (webView != null) {
            webView.evaluateJavascript("window.__tilianSyncSystemTheme && window.__tilianSyncSystemTheme()", null);
        }
    }

    private static String deviceNameSafe() {
        String m = Build.MODEL;
        return (m == null || m.trim().isEmpty()) ? "Android 设备" : m.trim();
    }

    /** 本机所有可用的 IPv4 地址（Wi-Fi 局域网 IP），192.168.* 排前面 */
    private List<String> localIpv4Addresses() {
        List<String> ips = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress addr : Collections.list(ni.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String host = addr.getHostAddress();
                        if (host != null && !ips.contains(host)) ips.add(host);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        Collections.sort(ips, (a, b) -> {
            int sa = a.startsWith("192.168.") ? 0 : (a.startsWith("10.") ? 1 : 2);
            int sb = b.startsWith("192.168.") ? 0 : (b.startsWith("10.") ? 1 : 2);
            return sa - sb;
        });
        return ips;
    }

    private static String jsonStr(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            switch (ch) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (ch < 0x20) sb.append(String.format("\\u%04x", (int) ch));
                    else sb.append(ch);
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static String jsonStrArray(List<String> list) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(jsonStr(list.get(i)));
        }
        sb.append(']');
        return sb.toString();
    }

    private static void writeHttp(OutputStream out, int code, String reason, String contentType, byte[] body)
            throws IOException {
        String headers = "HTTP/1.1 " + code + " " + reason
                + "\r\nContent-Type: " + contentType
                + "\r\nContent-Length: " + body.length
                + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    /** 处理局域网内另一台设备发来的拉取请求（GET /snapshot.tilian 或 /info） */
    private void handleSyncClient(Socket sock) {
        try {
            sock.setSoTimeout(5000);
            InputStream in = sock.getInputStream();
            java.io.ByteArrayOutputStream head = new java.io.ByteArrayOutputStream();
            int b;
            while ((b = in.read()) != -1) {
                head.write(b);
                if (b == '\n') {
                    byte[] arr = head.toByteArray();
                    int n = arr.length;
                    if (n >= 4 && arr[n - 4] == '\r' && arr[n - 3] == '\n' && arr[n - 2] == '\r' && arr[n - 1] == '\n') break;
                    if (n >= 2 && arr[n - 2] == '\n' && arr[n - 1] == '\n') break;
                }
                if (head.size() > 8192) break;
            }
            String reqText = new String(head.toByteArray(), StandardCharsets.UTF_8);
            String reqLine = reqText.split("\r?\n")[0].trim();
            String[] parts = reqLine.split(" ");
            String path = parts.length >= 2 ? parts[1] : "/";
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            OutputStream out = sock.getOutputStream();
            if ("/snapshot.tilian".equals(path)) {
                File f = syncShareFile;
                if (f == null || !f.exists()) {
                    writeHttp(out, 404, "Not Found", "application/json; charset=utf-8", new byte[0]);
                } else {
                    String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8"
                            + "\r\nContent-Length: " + f.length()
                            + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
                    out.write(headers.getBytes(StandardCharsets.UTF_8));
                    try (FileInputStream fin = new FileInputStream(f)) {
                        byte[] buf = new byte[64 * 1024];
                        int r;
                        while ((r = fin.read(buf)) != -1) out.write(buf, 0, r);
                    }
                    out.flush();
                }
            } else if ("/info".equals(path)) {
                String body = "{\"app\":\"tilian\",\"name\":" + jsonStr(deviceNameSafe())
                        + ",\"bytes\":" + (syncShareFile == null ? 0 : syncShareFile.length()) + "}";
                writeHttp(out, 200, "OK", "application/json; charset=utf-8", body.getBytes(StandardCharsets.UTF_8));
            } else {
                writeHttp(out, 404, "Not Found", "text/plain; charset=utf-8", new byte[0]);
            }
        } catch (Exception ignored) {
        } finally {
            try { sock.close(); } catch (Exception ignored) { }
        }
    }

    private synchronized void stopSyncServer() {
        syncRunning = false;
        if (syncServerSocket != null) {
            try { syncServerSocket.close(); } catch (Exception ignored) { }
            syncServerSocket = null;
        }
        if (syncUdpSocket != null) {
            try { syncUdpSocket.close(); } catch (Exception ignored) { }
            syncUdpSocket = null;
        }
    }

    /**
     * 前端主题 + 局域网同步桥（window.TilianNative）。
     * sync* 方法运行在 WebView 的 JavaBridge 线程，网络等待不会卡主线程。
     */
    private class ThemeBridge {
        @JavascriptInterface
        public boolean isSystemDark() {
            return systemDark();
        }

        @JavascriptInterface
        public void setTheme(final String theme) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_THEME, theme).apply();
            runOnUiThread(() -> applyShellTheme("dark".equals(theme)));
        }

        @JavascriptInterface
        public String getDeviceName() {
            return deviceNameSafe();
        }

        /** 清空共享快照文件，准备写入本机快照分块 */
        @JavascriptInterface
        public boolean syncBeginShare() {
            try {
                if (syncShareFile == null) syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
                try (FileOutputStream out = new FileOutputStream(syncShareFile, false)) {
                    out.write(new byte[0]);
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** 追加一块 base64 编码的快照数据（分块写入，避免大题库一次性过桥） */
        @JavascriptInterface
        public boolean syncWriteShareChunk(String base64) {
            if (base64 == null) return false;
            try {
                if (syncShareFile == null) syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
                byte[] data = Base64.getDecoder().decode(base64);
                try (FileOutputStream out = new FileOutputStream(syncShareFile, true)) {
                    out.write(data);
                    out.flush();
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** 启动本机临时 HTTP 服务（随机端口）+ UDP 发现应答，返回 {ok,port,name,ips} */
        @JavascriptInterface
        public String syncStartServer() {
            try {
                if (syncShareFile == null) syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
                if (!syncShareFile.exists()) {
                    return "{\"ok\":false,\"error\":\"还没有准备共享数据\"}";
                }
                stopSyncServer();
                final ServerSocket server = new ServerSocket(0);
                final int port = server.getLocalPort();
                syncServerSocket = server;
                syncRunning = true;

                Thread st = new Thread(() -> {
                    while (syncRunning && !server.isClosed()) {
                        try {
                            final Socket client = server.accept();
                            Thread ct = new Thread(() -> handleSyncClient(client), "tilian-sync-client");
                            ct.setDaemon(true);
                            ct.start();
                        } catch (Exception e) {
                            if (!syncRunning || server.isClosed()) break;
                        }
                    }
                }, "tilian-sync-http");
                st.setDaemon(true);
                st.start();

                // UDP 发现应答：收到 TILIAN_DISCOVER_V1 就回复自己的端口与机型
                try {
                    final DatagramSocket udp = new DatagramSocket(null);
                    udp.setReuseAddress(true);
                    udp.bind(new InetSocketAddress(SYNC_DISCOVERY_PORT));
                    syncUdpSocket = udp;
                    Thread ut = new Thread(() -> {
                        byte[] buf = new byte[256];
                        while (syncRunning && !udp.isClosed()) {
                            try {
                                DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                                udp.receive(pkt);
                                String msg = new String(pkt.getData(), pkt.getOffset(), pkt.getLength(),
                                        StandardCharsets.UTF_8).trim();
                                if (SYNC_DISCOVER_REQ.equals(msg)) {
                                    String reply = SYNC_PEER_PREFIX + port + "|" + deviceNameSafe();
                                    byte[] outBytes = reply.getBytes(StandardCharsets.UTF_8);
                                    udp.send(new DatagramPacket(outBytes, outBytes.length,
                                            pkt.getAddress(), pkt.getPort()));
                                }
                            } catch (Exception e) {
                                if (!syncRunning || udp.isClosed()) break;
                            }
                        }
                    }, "tilian-sync-udp");
                    ut.setDaemon(true);
                    ut.start();
                } catch (Exception ignored) {
                    // 发现端口被占用时仍可分（只是不能被自动发现）
                }

                return "{\"ok\":true,\"port\":" + port
                        + ",\"name\":" + jsonStr(deviceNameSafe())
                        + ",\"ips\":" + jsonStrArray(localIpv4Addresses()) + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + jsonStr("启动局域网服务失败：" + e.getMessage()) + "}";
            }
        }

        /** UDP 广播发现同一 Wi-Fi 下正在分享的设备，返回 [{ip,port,name}] */
        @JavascriptInterface
        public String syncDiscover() {
            DatagramSocket socket = null;
            try {
                socket = new DatagramSocket();
                socket.setBroadcast(true);
                socket.setSoTimeout(250);
                byte[] req = SYNC_DISCOVER_REQ.getBytes(StandardCharsets.UTF_8);
                Set<String> targets = new HashSet<>();
                targets.add("255.255.255.255");
                try {
                    Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
                    while (nis != null && nis.hasMoreElements()) {
                        NetworkInterface ni = nis.nextElement();
                        if (!ni.isUp() || ni.isLoopback()) continue;
                        for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                            InetAddress b = ia.getBroadcast();
                            if (b != null && b instanceof Inet4Address) targets.add(b.getHostAddress());
                        }
                    }
                } catch (Exception ignored) {
                }
                for (String target : targets) {
                    try {
                        socket.send(new DatagramPacket(req, req.length,
                                InetAddress.getByName(target), SYNC_DISCOVERY_PORT));
                    } catch (Exception ignored) {
                    }
                }
                Set<String> ownIps = new HashSet<>(localIpv4Addresses());
                Map<String, String> found = new LinkedHashMap<>();
                long deadline = System.currentTimeMillis() + 1800;
                byte[] buf = new byte[512];
                while (System.currentTimeMillis() < deadline) {
                    try {
                        DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                        socket.receive(pkt);
                        String msg = new String(pkt.getData(), pkt.getOffset(), pkt.getLength(),
                                StandardCharsets.UTF_8).trim();
                        if (!msg.startsWith(SYNC_PEER_PREFIX)) continue;
                        String rest = msg.substring(SYNC_PEER_PREFIX.length());
                        int bar = rest.indexOf('|');
                        if (bar <= 0) continue;
                        int port;
                        try {
                            port = Integer.parseInt(rest.substring(0, bar));
                        } catch (NumberFormatException e) {
                            continue;
                        }
                        String ip = pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : null;
                        if (ip == null || ownIps.contains(ip)) continue;
                        found.put(ip + ":" + port, rest.substring(bar + 1));
                    } catch (SocketTimeoutException ste) {
                        // 继续等待直到 deadline
                    } catch (Exception e) {
                        break;
                    }
                }
                StringBuilder sb = new StringBuilder("[");
                boolean first = true;
                for (Map.Entry<String, String> en : found.entrySet()) {
                    String key = en.getKey();
                    int c = key.lastIndexOf(':');
                    String ip = key.substring(0, c);
                    String port = key.substring(c + 1);
                    if (!first) sb.append(',');
                    first = false;
                    sb.append("{\"ip\":").append(jsonStr(ip))
                            .append(",\"port\":").append(port)
                            .append(",\"name\":").append(jsonStr(en.getValue() == null ? ip : en.getValue()))
                            .append('}');
                }
                sb.append(']');
                return sb.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + jsonStr("查找设备失败：" + e.getMessage()) + "}";
            } finally {
                if (socket != null) socket.close();
            }
        }

        /** 拉取对端快照到应用私有文件 sync-incoming.snapshot，返回 {ok,bytes} */
        @JavascriptInterface
        public String syncPull(String ip, int port) {
            HttpURLConnection conn = null;
            try {
                if (ip == null || ip.isEmpty() || port <= 0) {
                    return "{\"ok\":false,\"error\":\"设备地址无效\"}";
                }
                if (syncIncomingFile == null) syncIncomingFile = new File(getFilesDir(), "sync-incoming.snapshot");
                conn = (HttpURLConnection) new URL("http://" + ip + ":" + port + "/snapshot.tilian").openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(60000);
                conn.setRequestMethod("GET");
                conn.setUseCaches(false);
                int code = conn.getResponseCode();
                if (code != 200) {
                    return "{\"ok\":false,\"error\":" + jsonStr("对方返回错误（HTTP " + code + "）") + "}";
                }
                long total = 0;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(syncIncomingFile, false)) {
                    byte[] buf = new byte[64 * 1024];
                    int r;
                    while ((r = in.read(buf)) != -1) {
                        out.write(buf, 0, r);
                        total += r;
                    }
                    out.flush();
                }
                return "{\"ok\":true,\"bytes\":" + total + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + jsonStr("连接失败：" + e.getMessage()) + "}";
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        @JavascriptInterface
        public void syncStop() {
            stopSyncServer();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{ data.getData() };
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        stopSyncServer();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}