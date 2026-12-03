package com.chimiasama.leitorocr;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "BackgroundOcr", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class BackgroundOcrPlugin extends Plugin {
    @PluginMethod
    public void append(PluginCall call) {
        try {
            File folder = OcrService.folder(getContext());
            folder.mkdirs();
            if (OcrService.running || new File(folder, "job.json").exists()) {
                call.reject("Já existe um processamento em andamento ou aguardando retomada.");
                return;
            }
            try (FileOutputStream stream = new FileOutputStream(new File(folder, "source.pdf"),
                 !Boolean.TRUE.equals(call.getBoolean("first", false)))) {
                stream.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            }
            call.resolve();
        } catch (Exception error) { call.reject("Falha ao guardar o PDF para o OCR.", error); }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "afterPermission");
        } else afterPermission(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        try {
            File folder = OcrService.folder(getContext());
            File job = new File(folder, "job.json");
            if (OcrService.running) {
                call.reject("O OCR já está em execução.");
                return;
            }
            if (call.getObject("job") != null) {
                if (job.exists()) {
                    call.reject("Finalize ou retome o processamento que já está salvo.");
                    return;
                }
                OcrService.write(job, call.getObject("job"));
            } else if (!job.exists()) {
                call.reject("Nenhum processamento salvo.");
                return;
            }
            OcrService.pauseRequested = false;
            OcrService.running = true;
            ContextCompat.startForegroundService(getContext(), new Intent(getContext(), OcrService.class));
            call.resolve();
        } catch (Exception error) {
            OcrService.running = false;
            call.reject("Falha ao iniciar o OCR em segundo plano.", error);
        }
    }

    @PluginMethod
    public void pause(PluginCall call) {
        OcrService.pauseRequested = true;
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            File folder = OcrService.folder(getContext());
            File job = new File(folder, "job.json");
            JSObject response = new JSObject();
            if (!job.exists()) {
                call.resolve(response);
                return;
            }
            JSONObject config = OcrService.read(job);
            JSONArray queue = config.getJSONArray("pages");
            int after = Math.max(0, call.getInt("after", 0));
            JSArray results = new JSArray();
            for (int index = after; index < queue.length() && results.length() < 12; index++) {
                File result = new File(folder, index + ".json");
                if (!result.exists()) break;
                results.put(OcrService.read(result));
            }
            response.put("documentId", config.getString("documentId"));
            response.put("runId", config.getString("runId"));
            response.put("language", config.getString("language"));
            response.put("font", config.getString("font"));
            response.put("total", queue.length());
            if (config.has("copyMs")) response.put("copyMs", config.getLong("copyMs"));
            response.put("running", OcrService.running);
            response.put("results", results);
            File failure = new File(folder, "failure.json");
            if (failure.exists() && !OcrService.running) response.put("error", OcrService.read(failure).getString("message"));
            call.resolve(response);
        } catch (Exception error) { call.reject("Falha ao consultar o progresso do OCR.", error); }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        if (OcrService.running) {
            call.reject("Pause o OCR antes de excluir o processamento.");
            return;
        }
        File folder = OcrService.folder(getContext());
        File job = new File(folder, "job.json");
        try {
            if (job.exists() && !OcrService.read(job).getString("documentId").equals(call.getString("documentId"))) {
                call.reject("O processamento pertence a outro livro.");
                return;
            }
            File[] files = folder.listFiles();
            if (files != null) for (File file : files) {
                if (!file.delete()) throw new java.io.IOException("Falha ao limpar " + file.getName());
            }
            call.resolve();
        } catch (Exception error) { call.reject("Falha ao apagar o processamento.", error); }
    }
}
