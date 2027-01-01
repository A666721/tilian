package com.tilian.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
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
import java.io.ByteArrayOutputStream;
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
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

import org.json.JSONObject;

/**
 * 题炼 Android 壳：一个全屏 WebView 加载打包在 assets/www 下的离线应用。
 * 关键点：
 *  1. 用 WebViewAssetLoader 把本地资源映射到 https://appassets.androidplatform.net/assets/www/，
 *     保证 IndexedDB / localStorage 在安全来源下可用；
 *  2. onShowFileChooser 打开系统文件选择器，让网页里的 <input type="file"> 能选 HTML 题库；
 *  3. 返回键优先走网页历史（hash 路由），到头了再退出；
 *  4. 局域网同步桥（TilianNative.sync*）：同一 Wi-Fi 下两台设备直传刷题进度，
 *     只用本机临时 HTTP 服务 + UDP 广播发现；云同步桥（TilianNative.cloudRequest）
 *     通过 HTTPS 访问用户配置的 WebDAV，原生层使用 OkHttp 以支持 PROPFIND/MKCOL 等自定义方法。
 */
public class MainActivity extends Activity {

    private static final int REQ_FILE_CHOOSER = 1001;
    private static final String START_URL = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final String PREFS = "tilian";
    private static final String KEY_THEME = "theme";

    /** 云同步专用 HTTP 客户端：不跟随重定向，避免把 Basic 凭据带到其他主机。 */
    private static final OkHttpClient CLOUD_HTTP = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();

    /** 局域网发现：固定 UDP 端口 + 约定报文（同一局域网内只有装题炼的设备会应答） */
    private static final int SYNC_DISCOVERY_PORT = 8799;
    private static final String SYNC_DISCOVER_REQ = "TILIAN_DISCOVER_V1";
    private static final String SYNC_PEER_PREFIX = "TILIAN_PEER_V1|";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private WebViewAssetLoader assetLoader;

    private volatile boolean syncRunning = false;
    private volatile String syncShareToken = null;
    private volatile boolean syncDiscoverable = false;
    private ServerSocket syncServerSocket;
    private DatagramSocket syncUdpSocket;
    private File syncShareFile;
    private File syncIncomingFile;
    private FileOutputStream syncShareOut;
    private final Object syncDiscoverLock = new Object();
    private boolean syncDiscoverRunning = false;
    private String syncDiscoverOutput = null;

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
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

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

    private static String readStreamUtf8(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[32 * 1024];
        int r;
        while ((r = in.read(buf)) != -1) out.write(buf, 0, r);
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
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

    /** 每次分享生成的一次性配对码（8 位十六进制）：访问快照接口必须带上，防止同 Wi-Fi 设备未配对直接拉取 */
    private static String newSyncToken() {
        byte[] bytes = new byte[4];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02X", b & 0xFF));
        return sb.toString();
    }

    private static String queryParam(String query, String key) {
        if (query == null || query.isEmpty()) return "";
        for (String kv : query.split("&")) {
            int eq = kv.indexOf('=');
            if (eq > 0 && key.equals(kv.substring(0, eq))) {
                try {
                    return URLDecoder.decode(kv.substring(eq + 1), "UTF-8");
                } catch (Exception e) {
                    return "";
                }
            }
        }
        return "";
    }

    /** 处理局域网内另一台设备发来的拉取请求（GET /snapshot.tilian?k=配对码） */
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
            String method = parts.length >= 1 ? parts[0] : "";
            String rawPath = parts.length >= 2 ? parts[1] : "/";
            String path = rawPath;
            String query = "";
            int q = rawPath.indexOf('?');
            if (q >= 0) {
                query = rawPath.substring(q + 1);
                path = rawPath.substring(0, q);
            }
            OutputStream out = sock.getOutputStream();
            String currentToken = syncShareToken;
            String reqToken = queryParam(query, "k");
            if (currentToken == null || reqToken.isEmpty()
                    || !MessageDigest.isEqual(currentToken.getBytes(StandardCharsets.UTF_8),
                            reqToken.getBytes(StandardCharsets.UTF_8))) {
                writeHttp(out, 403, "Forbidden", "text/plain; charset=utf-8",
                        "配对码不正确，请在分享设备上查看配对码".getBytes(StandardCharsets.UTF_8));
                return;
            }
            if (!"GET".equalsIgnoreCase(method)) {
                writeHttp(out, 405, "Method Not Allowed", "text/plain; charset=utf-8", new byte[0]);
                return;
            }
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

    private synchronized void closeSyncShareOut() {
        if (syncShareOut != null) {
            try { syncShareOut.close(); } catch (Exception ignored) { }
            syncShareOut = null;
        }
    }

    private synchronized void stopSyncServer() {
        stopSyncServerInternal(true);
    }

    private synchronized void stopSyncServerInternal(boolean deleteShare) {
        syncRunning = false;
        closeSyncShareOut();
        syncShareToken = null;
        syncDiscoverable = false;
        if (syncServerSocket != null) {
            try { syncServerSocket.close(); } catch (Exception ignored) { }
            syncServerSocket = null;
        }
        if (syncUdpSocket != null) {
            try { syncUdpSocket.close(); } catch (Exception ignored) { }
            syncUdpSocket = null;
        }
        if (deleteShare && syncShareFile != null && syncShareFile.exists()) {
            try { syncShareFile.delete(); } catch (Exception ignored) { }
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

        /** 清空共享快照文件并保持输出流打开，准备写入本机快照分块（减少每块重开文件的开销） */
        @JavascriptInterface
        public synchronized boolean syncBeginShare() {
            try {
                closeSyncShareOut();
                if (syncShareFile == null) syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
                syncShareOut = new FileOutputStream(syncShareFile, false);
                return true;
            } catch (Exception e) {
                closeSyncShareOut();
                return false;
            }
        }

        /** 追加一块 base64 编码的快照数据（分块写入，避免大题库一次性过桥） */
        @JavascriptInterface
        public synchronized boolean syncWriteShareChunk(String base64) {
            if (base64 == null) return false;
            try {
                if (syncShareOut == null) {
                    if (syncShareFile == null) syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
                    syncShareOut = new FileOutputStream(syncShareFile, true);
                }
                byte[] data = Base64.getDecoder().decode(base64);
                syncShareOut.write(data);
                return true;
            } catch (Exception e) {
                closeSyncShareOut();
                return false;
            }
        }

        /** 启动本机临时 HTTP 服务（随机端口）+ UDP 发现应答，返回 {ok,port,name,ips,token,discoverable} */
        @JavascriptInterface
        public String syncStartServer() {
            synchronized (MainActivity.this) {
                try {
                    if (syncShareFile == null) syncShareFile = new File(getFilesDir(), "sync-share.snapshot");
                    if (syncShareOut != null) {
                        try { syncShareOut.flush(); } catch (Exception ignored) { }
                        closeSyncShareOut();
                    }
                    if (!syncShareFile.exists()) {
                        return "{\"ok\":false,\"error\":\"还没有准备共享数据\"}";
                    }
                    stopSyncServerInternal(false);
                    final ServerSocket server = new ServerSocket(0);
                    final int port = server.getLocalPort();
                    final String token = newSyncToken();
                    syncShareToken = token;
                    syncDiscoverable = false;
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

                    // UDP 发现应答：收到 TILIAN_DISCOVER_V1 就回复自己的端口、配对码与机型
                    try {
                        final DatagramSocket udp = new DatagramSocket(null);
                        udp.setReuseAddress(true);
                        udp.bind(new InetSocketAddress(SYNC_DISCOVERY_PORT));
                        syncUdpSocket = udp;
                        syncDiscoverable = true;
                        Thread ut = new Thread(() -> {
                            byte[] buf = new byte[256];
                            while (syncRunning && !udp.isClosed()) {
                                try {
                                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                                    udp.receive(pkt);
                                    String msg = new String(pkt.getData(), pkt.getOffset(), pkt.getLength(),
                                            StandardCharsets.UTF_8).trim();
                                    if (SYNC_DISCOVER_REQ.equals(msg)) {
                                        String reply = SYNC_PEER_PREFIX + port + "|" + token + "|" + deviceNameSafe();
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
                        // 发现端口被占用时仍可分享（页面会提示改用手动输入地址 + 配对码）
                        syncDiscoverable = false;
                    }

                    return "{\"ok\":true,\"port\":" + port
                            + ",\"name\":" + jsonStr(deviceNameSafe())
                            + ",\"ips\":" + jsonStrArray(localIpv4Addresses())
                            + ",\"token\":" + jsonStr(token)
                            + ",\"discoverable\":" + syncDiscoverable + "}";
                } catch (Exception e) {
                    stopSyncServerInternal(false);
                    return "{\"ok\":false,\"error\":" + jsonStr("启动局域网服务失败：" + e.getMessage()) + "}";
                }
            }
        }

        /** UDP 广播发现同一 Wi-Fi 下正在分享的设备，返回 [{ip,port,name,token}]（同步阻塞，兼容旧调用） */
        @JavascriptInterface
        public String syncDiscover() {
            return doSyncDiscover();
        }

        /** 异步发现：启动后台线程发送广播，前端轮询 syncDiscoverResult 避免卡住界面 */
        @JavascriptInterface
        public String syncDiscoverStart() {
            synchronized (syncDiscoverLock) {
                if (syncDiscoverRunning) return "{\"ok\":false,\"error\":\"正在查找设备，请稍候\"}";
                syncDiscoverRunning = true;
                syncDiscoverOutput = null;
            }
            Thread t = new Thread(() -> {
                String out = doSyncDiscover();
                synchronized (syncDiscoverLock) {
                    syncDiscoverOutput = out;
                    syncDiscoverRunning = false;
                }
            }, "tilian-sync-discover");
            t.setDaemon(true);
            t.start();
            return "{\"ok\":true}";
        }

        /** 读取异步发现结果；仍在查找时返回 null */
        @JavascriptInterface
        public String syncDiscoverResult() {
            synchronized (syncDiscoverLock) {
                if (syncDiscoverRunning) return null;
                return syncDiscoverOutput;
            }
        }

        private String doSyncDiscover() {
            DatagramSocket socket = null;
            try {
                socket = new DatagramSocket();
                socket.setBroadcast(true);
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
                        InetAddress addr = InetAddress.getByName(target);
                        // 即时连发两次，降低 Wi-Fi 单播/广播丢包导致的“搜不到设备”
                        socket.send(new DatagramPacket(req, req.length, addr, SYNC_DISCOVERY_PORT));
                        socket.send(new DatagramPacket(req, req.length, addr, SYNC_DISCOVERY_PORT));
                    } catch (Exception ignored) {
                    }
                }
                Set<String> ownIps = new HashSet<>(localIpv4Addresses());
                Map<String, String[]> found = new LinkedHashMap<>();
                final long start = System.currentTimeMillis();
                final long hardDeadline = start + 900; // 最多等 900ms，比旧版 1800ms 快一倍
                long quietUntil = 0; // 收到第一台设备回复后最多再等 180ms 收其他设备
                while (true) {
                    long now = System.currentTimeMillis();
                    long deadline = quietUntil > 0 ? Math.min(hardDeadline, quietUntil) : hardDeadline;
                    if (now >= deadline) break;
                    try {
                        socket.setSoTimeout((int) Math.max(50, deadline - now));
                        byte[] buf = new byte[512];
                        DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                        socket.receive(pkt);
                        String msg = new String(pkt.getData(), pkt.getOffset(), pkt.getLength(),
                                StandardCharsets.UTF_8).trim();
                        if (!msg.startsWith(SYNC_PEER_PREFIX)) continue;
                        String rest = msg.substring(SYNC_PEER_PREFIX.length());
                        int bar1 = rest.indexOf('|');
                        int bar2 = bar1 >= 0 ? rest.indexOf('|', bar1 + 1) : -1;
                        if (bar1 <= 0 || bar2 <= bar1 + 1) continue; // 旧版本没有配对码，忽略
                        int port;
                        try {
                            port = Integer.parseInt(rest.substring(0, bar1));
                        } catch (NumberFormatException e) {
                            continue;
                        }
                        String token = rest.substring(bar1 + 1, bar2).trim();
                        if (token.isEmpty()) continue;
                        String ip = pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : null;
                        if (ip == null || ownIps.contains(ip)) continue;
                        found.put(ip + ":" + port, new String[]{token, rest.substring(bar2 + 1)});
                        quietUntil = System.currentTimeMillis() + 180;
                    } catch (SocketTimeoutException ste) {
                        if (quietUntil > 0) break;
                    } catch (Exception e) {
                        break;
                    }
                }
                StringBuilder sb = new StringBuilder("[");
                boolean first = true;
                for (Map.Entry<String, String[]> en : found.entrySet()) {
                    String key = en.getKey();
                    int c = key.lastIndexOf(':');
                    String ip = key.substring(0, c);
                    String port = key.substring(c + 1);
                    String name = en.getValue()[1];
                    if (!first) sb.append(',');
                    first = false;
                    sb.append("{\"ip\":").append(jsonStr(ip))
                            .append(",\"port\":").append(port)
                            .append(",\"name\":").append(jsonStr(name == null || name.isEmpty() ? ip : name))
                            .append(",\"token\":").append(jsonStr(en.getValue()[0]))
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

        /** 拉取对端快照到应用私有文件 sync-incoming.snapshot（必须带分享页的配对码），返回 {ok,bytes} */
        @JavascriptInterface
        public String syncPull(String ip, int port, String token) {
            HttpURLConnection conn = null;
            try {
                if (ip == null || ip.isEmpty() || port <= 0 || port > 65535) {
                    return "{\"ok\":false,\"error\":\"设备地址无效\"}";
                }
                if (!ip.matches("[0-9a-fA-F:.]+")) {
                    return "{\"ok\":false,\"error\":\"设备地址格式不正确\"}";
                }
                if (token == null || token.trim().isEmpty()) {
                    return "{\"ok\":false,\"error\":\"缺少配对码，请在分享设备上查看\"}";
                }
                if (syncIncomingFile == null) syncIncomingFile = new File(getFilesDir(), "sync-incoming.snapshot");
                String url = "http://" + ip + ":" + port + "/snapshot.tilian?k="
                        + URLEncoder.encode(token.trim(), "UTF-8");
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(60000);
                conn.setRequestMethod("GET");
                conn.setUseCaches(false);
                conn.setInstanceFollowRedirects(false);
                int code = conn.getResponseCode();
                if (code == 403) {
                    return "{\"ok\":false,\"error\":\"配对码不正确（或对方已停止分享），请核对分享页上的配对码\"}";
                }
                if (code != 200) {
                    return "{\"ok\":false,\"error\":" + jsonStr("对方返回错误（HTTP " + code + "），请确认两台设备都是最新版题炼") + "}";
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

        /**
         * 云同步（WebDAV）通用 HTTPS 请求桥：在原生线程里发请求，避开 WebView CORS 限制。
         * method 仅允许 GET/PUT/PROPFIND/MKCOL/DELETE/HEAD/OPTIONS；返回 {ok,status,body} 或 {ok:false,error}。
         */
        @JavascriptInterface
        public String cloudRequest(String method, String url, String headersJson, String body) {
            try {
                if (method == null) return "{\"ok\":false,\"error\":\"缺少请求方法\"}";
                String m = method.trim().toUpperCase(Locale.ROOT);
                if (!m.matches("GET|PUT|PROPFIND|MKCOL|DELETE|HEAD|OPTIONS")) {
                    return "{\"ok\":false,\"error\":\"不支持的请求方法\"}";
                }
                if (url == null || url.isEmpty()) return "{\"ok\":false,\"error\":\"请求地址为空\"}";
                HttpUrl u = HttpUrl.parse(url);
                if (u == null) return "{\"ok\":false,\"error\":\"请求地址格式错误\"}";
                if (!"https".equalsIgnoreCase(u.scheme())) {
                    return "{\"ok\":false,\"error\":\"云同步只支持 HTTPS 地址\"}";
                }
                // 系统 HttpURLConnection 只允许标准方法，PROPFIND/MKCOL 会被直接拒绝；
                // 改用 OkHttp 才能向坚果云等 WebDAV 服务发自定义方法。
                JSONObject hdr = new JSONObject(headersJson == null || headersJson.trim().isEmpty() ? "{}" : headersJson);
                RequestBody reqBody = null;
                if (!"GET".equals(m) && !"HEAD".equals(m)) {
                    byte[] data = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
                    String contentType = hdr.optString("Content-Type", "").trim();
                    MediaType mediaType = contentType.isEmpty() ? null : MediaType.parse(contentType);
                    // OkHttp 会用 RequestBody 的媒体类型写入 Content-Type，必须在创建时带入，
                    // 否则请求头里的 JSON 类型会被 octet-stream 覆盖。
                    reqBody = RequestBody.create(mediaType, data);
                }
                Request.Builder rb = new Request.Builder().url(u).method(m, reqBody);
                Iterator<String> keys = hdr.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (k == null || k.trim().isEmpty()) continue;
                    if ("Content-Length".equalsIgnoreCase(k) || "Host".equalsIgnoreCase(k)
                            || "Connection".equalsIgnoreCase(k) || "Transfer-Encoding".equalsIgnoreCase(k)
                            || "Expect".equalsIgnoreCase(k) || "Upgrade".equalsIgnoreCase(k)) continue;
                    if (reqBody != null && "Content-Type".equalsIgnoreCase(k)) continue;
                    rb.header(k, hdr.optString(k, ""));
                }
                try (Response resp = CLOUD_HTTP.newCall(rb.build()).execute()) {
                    int code = resp.code();
                    ResponseBody respBody = resp.body();
                    String respText = "";
                    if (respBody != null) respText = respBody.string();
                    return "{\"ok\":true,\"status\":" + code + ",\"body\":" + jsonStr(respText) + "}";
                }
            } catch (Exception e) {
                String msg = e.getMessage();
                if (msg == null || msg.trim().isEmpty()) msg = e.getClass().getSimpleName();
                return "{\"ok\":false,\"error\":" + jsonStr("网络请求失败：" + msg) + "}";
            }
        }

        /** 读取并合并完同步数据后清理接收文件，避免题库数据长期留在私有目录 */
        @JavascriptInterface
        public void syncClearIncoming() {
            try {
                if (syncIncomingFile != null && syncIncomingFile.exists()) syncIncomingFile.delete();
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void syncStop() {
            stopSyncServer();
        }

        // ── 敏感配置加密存储桥：WebDAV 账号密码等不再明文落 localStorage ──
        // 密钥存 AndroidKeyStore（不可导出），值以 AES-256-GCM 加密后存应用私有
        // SharedPreferences；仅在 JS 主动调用时写入/读取，不回传给日志。
        private static final String SECURE_KEY_ALIAS = "tilian-secure";
        private static final String SECURE_PREF_PREFIX = "sec_";

        private static boolean secureKeyNameValid(String key) {
            return key != null && key.matches("[A-Za-z0-9._-]{1,64}");
        }

        private SecretKey getOrCreateSecureKey() throws Exception {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(SECURE_KEY_ALIAS)) {
                KeyGenerator kg = KeyGenerator.getInstance(
                        KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                kg.init(new KeyGenParameterSpec.Builder(SECURE_KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
                kg.generateKey();
            }
            return ((KeyStore.SecretKeyEntry) ks.getEntry(SECURE_KEY_ALIAS, null)).getSecretKey();
        }

        private boolean setSecureStringInternal(String key, String value) {
            if (!secureKeyNameValid(key) || value == null) return false;
            try {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, getOrCreateSecureKey());
                String packed = Base64.getEncoder().encodeToString(c.getIV())
                        + ":" + Base64.getEncoder().encodeToString(c.doFinal(value.getBytes(StandardCharsets.UTF_8)));
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putString(SECURE_PREF_PREFIX + key, packed).apply();
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** 返回明文（仅限本机 JS 桥调用）；无值或损坏时返回 null */
        private String getSecureStringInternal(String key) {
            if (!secureKeyNameValid(key)) return null;
            try {
                String packed = getSharedPreferences(PREFS, MODE_PRIVATE)
                        .getString(SECURE_PREF_PREFIX + key, null);
                if (packed == null) return null;
                int sep = packed.indexOf(':');
                if (sep <= 0) return null;
                byte[] iv = Base64.getDecoder().decode(packed.substring(0, sep));
                byte[] ct = Base64.getDecoder().decode(packed.substring(sep + 1));
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, getOrCreateSecureKey(), new GCMParameterSpec(128, iv));
                return new String(c.doFinal(ct), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return null;
            }
        }

        @JavascriptInterface
        public boolean setSecureString(String key, String value) {
            return setSecureStringInternal(key, value);
        }

        @JavascriptInterface
        public String getSecureString(String key) {
            return getSecureStringInternal(key);
        }

        @JavascriptInterface
        public boolean clearSecureString(String key) {
            if (!secureKeyNameValid(key)) return false;
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .remove(SECURE_PREF_PREFIX + key).apply();
            return true;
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