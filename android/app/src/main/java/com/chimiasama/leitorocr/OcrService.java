package com.chimiasama.leitorocr;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.AtomicFile;
import androidx.core.app.NotificationCompat;
import com.googlecode.tesseract.android.TessBaseAPI;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.GZIPInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

public class OcrService extends Service {
    private static final String CHANNEL = "book_ocr";
    private static final int NOTIFICATION = 20;
    private static final String PAUSE = "pause";
    static volatile boolean running;
    static volatile boolean pauseRequested;
    private Thread worker;

    static File folder(Context context) { return new File(context.getFilesDir(), "native-ocr"); }
    static JSONObject read(File file) throws Exception {
        return new JSONObject(new String(new AtomicFile(file).readFully(), StandardCharsets.UTF_8));
    }
    static void write(File file, JSONObject object) throws Exception {
        AtomicFile atomic = new AtomicFile(file);
        FileOutputStream stream = atomic.startWrite();
        try {
            stream.write(object.toString().getBytes(StandardCharsets.UTF_8));
            atomic.finishWrite(stream);
        } catch (Exception error) {
            atomic.failWrite(stream);
            throw error;
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && PAUSE.equals(intent.getAction())) {
            pauseRequested = true;
            if (worker == null) stopSelf();
            return START_NOT_STICKY;
        }
        if (worker != null) return START_NOT_STICKY;
        running = true;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Processamento de livros", NotificationManager.IMPORTANCE_LOW));
        startForeground(NOTIFICATION, notification("Preparando o livro…", 0, 0));
        worker = new Thread(this::process, "leitorocr-native");
        worker.start();
        return START_NOT_STICKY;
    }

    private Notification notification(String text, int count, int total) {
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), flags);
        PendingIntent pause = PendingIntent.getService(this, 1, new Intent(this, OcrService.class).setAction(PAUSE), flags);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setContentTitle("LeitorOCR")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_search)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setProgress(total, count, total == 0)
            .addAction(android.R.drawable.ic_media_pause, "Pausar", pause)
            .build();
    }

    @Override public void onTimeout(int startId, int foregroundServiceType) {
        pauseRequested = true;
        stopSelf();
    }

    @Override public void onDestroy() {
        pauseRequested = true;
        super.onDestroy();
    }

    private void process() {
        File directory = folder(this);
        File failure = new File(directory, "failure.json");
        TessBaseAPI tess = null;
        PowerManager.WakeLock wake = getSystemService(PowerManager.class)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LeitorOCR:page");
        try {
            new AtomicFile(failure).delete();
            JSONObject job = read(new File(directory, "job.json"));
            JSONArray pages = job.getJSONArray("pages");
            int dpi = job.optInt("dpi", 200);
            boolean legacy = !job.has("suppressWatermark");
            boolean suppressWatermark = job.optBoolean("suppressWatermark", job.optBoolean("enhance"));
            boolean enhance = !legacy && job.optBoolean("enhance");
            // Jobs saved by previous APKs have no explicit pixel limit.
            int pixelLimit = job.optInt("pixelLimit", (enhance || suppressWatermark) ? 3800 : dpi <= 220 ? 1850 : 2300);
            File models = new File(getFilesDir(), "ocr-models-v1");
            String language = job.getString("language");
            for (String model : language.split("\\+")) {
                if (!model.equals("por") && !model.equals("eng")) {
                    throw new java.io.IOException("Idioma de OCR inválido.");
                }
                prepareModel(models, model);
            }
            tess = new TessBaseAPI();
            if (!tess.init(models.getAbsolutePath(), language, TessBaseAPI.OEM_LSTM_ONLY)) {
                throw new java.io.IOException("Não foi possível carregar o modelo de OCR.");
            }
            tess.setPageSegMode(TessBaseAPI.PageSegMode.PSM_AUTO);

            try (ParcelFileDescriptor source = ParcelFileDescriptor.open(new File(directory, "source.pdf"), ParcelFileDescriptor.MODE_READ_ONLY);
                 PdfRenderer pdf = new PdfRenderer(source)) {
                for (int index = 0; index < pages.length() && !pauseRequested; index++) {
                    File result = new File(directory, index + ".json");
                    if (result.exists()) continue;
                    int number = pages.getInt(index);
                    getSystemService(NotificationManager.class).notify(NOTIFICATION,
                        notification("Lendo página " + number, index, pages.length()));
                    JSONObject output;
                    long started = SystemClock.elapsedRealtime();
                    wake.acquire(180_000L);
                    try (PdfRenderer.Page page = pdf.openPage(number - 1)) {
                        output = recognize(page, tess, number, dpi, pixelLimit, enhance, suppressWatermark);
                    } catch (Exception error) {
                        output = new JSONObject().put("pageNumber", number)
                            .put("error", error.getMessage() == null ? "Falha na leitura da página." : error.getMessage());
                    } finally {
                        if (wake.isHeld()) wake.release();
                    }
                    write(result, output.put("elapsedMs", SystemClock.elapsedRealtime() - started));
                }
            }
        } catch (Exception error) {
            try {
                write(failure, new JSONObject().put("message",
                    error.getMessage() == null ? "Falha no processamento em segundo plano." : error.getMessage()));
            } catch (Exception ignored) {
                android.util.Log.e("LeitorOCR", "Falha ao guardar o erro do OCR.", error);
            }
        } finally {
            if (tess != null) tess.recycle();
            running = false;
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
    }

    private void prepareModel(File root, String language) throws Exception {
        File directory = new File(root, "tessdata");
        directory.mkdirs();
        File file = new File(directory, language + ".traineddata");
        if (file.exists()) return;
        AtomicFile atomic = new AtomicFile(file);
        try (InputStream input = new GZIPInputStream(getAssets().open("public/ocr/" + language + ".traineddata"))) {
            FileOutputStream output = atomic.startWrite();
            try {
                byte[] buffer = new byte[65536];
                int size;
                while ((size = input.read(buffer)) != -1) output.write(buffer, 0, size);
                atomic.finishWrite(output);
            } catch (Exception error) {
                atomic.failWrite(output);
                throw error;
            }
        }
    }

    private boolean isWhitePage(Bitmap bitmap) {
        int width = bitmap.getWidth();
        int[] row = new int[width];
        for (int y = 0; y < bitmap.getHeight(); y++) {
            bitmap.getPixels(row, 0, width, 0, y, width, 1);
            for (int pixel : row) {
                if (Color.red(pixel) < 245 || Color.green(pixel) < 245 || Color.blue(pixel) < 245) return false;
            }
        }
        return true;
    }

    private JSONObject recognize(PdfRenderer.Page page, TessBaseAPI tess, int number, int dpi, int pixelLimit, boolean enhance, boolean suppressWatermark) throws Exception {
        int longest = Math.max(page.getWidth(), page.getHeight());
        float scale = Math.min(dpi / 72f, (float) pixelLimit / longest);
        int width = Math.max(1, Math.round(page.getWidth() * scale));
        int height = Math.max(1, Math.round(page.getHeight() * scale));
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        try {
            bitmap.eraseColor(Color.WHITE);
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
            int dark = 0;
            for (int y = 0; y < 64; y++) {
                for (int x = 0; x < 64; x++) {
                    int pixel = bitmap.getPixel(x * width / 64, y * height / 64);
                    if ((Color.red(pixel) + Color.green(pixel) + Color.blue(pixel)) / 3 < 215) dark++;
                }
            }
            boolean blank = dark < 7;
            JSONObject result = new JSONObject().put("pageNumber", number).put("widthPt", page.getWidth())
                .put("heightPt", page.getHeight()).put("width", width).put("height", height).put("blank", blank);
            if (dark == 0 && isWhitePage(bitmap)) return result;
            if (suppressWatermark) {
                byte[] gray = buildWatermarkCleanedGray(bitmap, width, height);
                if (enhance) {
                    for (int i = 0; i < gray.length; i++) gray[i] = (byte) stretch(gray[i] & 0xFF);
                }
                bitmap.recycle();
                bitmap = null;
                tess.setImage(gray, width, height, 1, width);
            } else {
                if (enhance) {
                    int[] row = new int[width];
                    for (int y = 0; y < height; y++) {
                        bitmap.getPixels(row, 0, width, 0, y, width, 1);
                        for (int x = 0; x < width; x++) {
                            int pixel = row[x];
                            row[x] = Color.rgb(stretch(Color.red(pixel)), stretch(Color.green(pixel)), stretch(Color.blue(pixel)));
                        }
                        bitmap.setPixels(row, 0, width, 0, y, width, 1);
                    }
                }
                tess.setImage(bitmap);
            }
            tess.setVariable("user_defined_dpi", Integer.toString(Math.max(70, Math.round(scale * 72))));
            String hocr = tess.getHOCRText(0);
            return result.put("hocr", hocr == null ? "" : hocr);
        } finally {
            tess.clear();
            if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle();
        }
    }

    private int stretch(int level) {
        return Math.max(0, Math.min(255, Math.round((level - 40) * 255f / 185f)));
    }

    private byte[] buildWatermarkCleanedGray(Bitmap bitmap, int width, int height) {
        int[] row = new int[width];
        byte[] lum = new byte[width * height];
        for (int y = 0; y < height; y++) {
            bitmap.getPixels(row, 0, width, 0, y, width, 1);
            int rowOffset = y * width;
            for (int x = 0; x < width; x++) {
                int px = row[x];
                int r = Color.red(px);
                int g = Color.green(px);
                int b = Color.blue(px);
                int lightest = Math.max(r, Math.max(g, b));
                int darkest = Math.min(r, Math.min(g, b));
                int chroma = lightest - darkest;
                float light = lightest + chroma * 0.65f * Math.min(1f, lightest / 136f);
                int gray = Math.max(0, Math.min(255, Math.round((light - 58f) * 255f / 160f)));
                lum[rowOffset + x] = (byte) gray;
            }
        }
        if (width < 16 || height < 16) return lum;

        int block = Math.max(3, Math.min(6, Math.round(Math.max(width, height) / 480f)));
        int dsW = Math.max(1, (width + block - 1) / block);
        int dsH = Math.max(1, (height + block - 1) / block);
        int[] ds = new int[dsW * dsH];

        for (int dy = 0; dy < dsH; dy++) {
            int y0 = dy * block;
            int y1 = Math.min(height, y0 + block);
            for (int dx = 0; dx < dsW; dx++) {
                int x0 = dx * block;
                int x1 = Math.min(width, x0 + block);
                int maxVal = 0;
                for (int y = y0; y < y1; y++) {
                    int off = y * width;
                    for (int x = x0; x < x1; x++) {
                        int v = lum[off + x] & 0xFF;
                        if (v > maxVal) maxVal = v;
                    }
                }
                ds[dy * dsW + dx] = maxVal;
            }
        }

        int[] dilateH = new int[dsW * dsH];
        int[] dilateV = new int[dsW * dsH];
        int[] bg = new int[dsW * dsH];
        int rDil = 3;
        for (int y = 0; y < dsH; y++) {
            int rOff = y * dsW;
            for (int x = 0; x < dsW; x++) {
                int m = 0;
                for (int k = Math.max(0, x - rDil); k <= Math.min(dsW - 1, x + rDil); k++) {
                    if (ds[rOff + k] > m) m = ds[rOff + k];
                }
                dilateH[rOff + x] = m;
            }
        }
        for (int y = 0; y < dsH; y++) {
            for (int x = 0; x < dsW; x++) {
                int m = 0;
                for (int k = Math.max(0, y - rDil); k <= Math.min(dsH - 1, y + rDil); k++) {
                    int v = dilateH[k * dsW + x];
                    if (v > m) m = v;
                }
                dilateV[y * dsW + x] = m;
            }
        }
        for (int y = 0; y < dsH; y++) {
            for (int x = 0; x < dsW; x++) {
                int sum = 0;
                int count = 0;
                for (int ky = Math.max(0, y - 1); ky <= Math.min(dsH - 1, y + 1); ky++) {
                    for (int kx = Math.max(0, x - 1); kx <= Math.min(dsW - 1, x + 1); kx++) {
                        sum += dilateV[ky * dsW + kx];
                        count++;
                    }
                }
                bg[y * dsW + x] = Math.round((float) sum / count);
            }
        }

        for (int y = 0; y < height; y++) {
            float fy = Math.min(dsH - 1, (float) y / block);
            int y0 = (int) fy;
            int y1 = Math.min(dsH - 1, y0 + 1);
            float ty = fy - y0;
            int off = y * width;
            for (int x = 0; x < width; x++) {
                float fx = Math.min(dsW - 1, (float) x / block);
                int x0 = (int) fx;
                int x1 = Math.min(dsW - 1, x0 + 1);
                float tx = fx - x0;
                float localBg =
                    bg[y0 * dsW + x0] * (1f - tx) * (1f - ty) +
                    bg[y0 * dsW + x1] * tx * (1f - ty) +
                    bg[y1 * dsW + x0] * (1f - tx) * ty +
                    bg[y1 * dsW + x1] * tx * ty;
                float denom = Math.max(92f, localBg);
                int ratio = Math.min(255, Math.round(((lum[off + x] & 0xFF) * 255f) / denom));
                lum[off + x] = (byte) ratio;
            }
        }

        byte[] nearInk = new byte[width * height];
        for (int y = 0; y < height; y++) {
            int yMin = Math.max(0, y - 2);
            int yMax = Math.min(height - 1, y + 2);
            int off = y * width;
            for (int x = 0; x < width; x++) {
                if ((lum[off + x] & 0xFF) >= 105) continue;
                int xMin = Math.max(0, x - 2);
                int xMax = Math.min(width - 1, x + 2);
                for (int ky = yMin; ky <= yMax; ky++) {
                    int kRow = ky * width;
                    for (int kx = xMin; kx <= xMax; kx++) {
                        nearInk[kRow + kx] = 1;
                    }
                }
            }
        }

        for (int p = 0; p < lum.length; p++) {
            int ratio = lum[p] & 0xFF;
            int cleaned;
            if (ratio >= 212) {
                cleaned = 255;
            } else if (nearInk[p] == 0 && ratio >= 122) {
                cleaned = Math.min(255, 224 + Math.round(((ratio - 122) / 90f) * 31f));
            } else {
                cleaned = Math.max(0, Math.min(255, Math.round(((ratio - 22) / 190f) * 255f)));
            }
            lum[p] = (byte) cleaned;
        }
        return lum;
    }
}
