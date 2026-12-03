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
            boolean enhance = job.optBoolean("enhance");
            // Jobs saved by previous APKs have no explicit pixel limit.
            int pixelLimit = job.optInt("pixelLimit", enhance ? 3800 : dpi <= 220 ? 1850 : 2300);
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
                        output = recognize(page, tess, number, dpi, pixelLimit, enhance);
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

    private JSONObject recognize(PdfRenderer.Page page, TessBaseAPI tess, int number, int dpi, int pixelLimit, boolean enhance) throws Exception {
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
            if (!enhance && dark == 0 && isWhitePage(bitmap)) return result;
            if (enhance) {
                int[] row = new int[width];
                for (int y = 0; y < height; y++) {
                    bitmap.getPixels(row, 0, width, 0, y, width, 1);
                    for (int x = 0; x < width; x++) {
                        int level = (Color.red(row[x]) + Color.green(row[x]) + Color.blue(row[x])) / 3;
                        int value = Math.max(0, Math.min(255, (level - 40) * 255 / 185));
                        row[x] = Color.rgb(value, value, value);
                    }
                    bitmap.setPixels(row, 0, width, 0, y, width, 1);
                }
            }
            tess.setImage(bitmap);
            tess.setVariable("user_defined_dpi", Integer.toString(Math.max(70, Math.round(scale * 72))));
            String hocr = tess.getHOCRText(0);
            return result.put("hocr", hocr == null ? "" : hocr);
        } finally {
            tess.clear();
            bitmap.recycle();
        }
    }
}
