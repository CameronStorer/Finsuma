package com.cameronstorer.finsuma.repository;

import androidx.annotation.NonNull;

import com.cameronstorer.finsuma.App;
import com.cameronstorer.finsuma.interfaces.ScanCallback;
import com.cameronstorer.finsuma.subsonic.base.ApiResponse;
import com.cameronstorer.finsuma.subsonic.models.ScanStatus;

import retrofit2.Call;
import retrofit2.Callback;

public class ScanRepository {
    public void startScan(ScanCallback callback) {
        App.getSubsonicClientInstance(false)
                .getMediaLibraryScanningClient()
                .startScan()
                .enqueue(statusCallback(callback));
    }

    // Finsuma: this used to call startScan() again, restarting the scan on every poll.
    public void getScanStatus(ScanCallback callback) {
        App.getSubsonicClientInstance(false)
                .getMediaLibraryScanningClient()
                .getScanStatus()
                .enqueue(statusCallback(callback));
    }

    private static Callback<ApiResponse> statusCallback(ScanCallback callback) {
        return new Callback<ApiResponse>() {
            @Override
            public void onResponse(@NonNull Call<ApiResponse> call, @NonNull retrofit2.Response<ApiResponse> response) {
                if (response.isSuccessful() && response.body() != null && response.body().getSubsonicResponse() != null) {
                    if (response.body().getSubsonicResponse().getError() != null) {
                        callback.onError(new Exception(response.body().getSubsonicResponse().getError().getMessage()));
                    } else if (response.body().getSubsonicResponse().getScanStatus() != null) {
                        ScanStatus status = response.body().getSubsonicResponse().getScanStatus();
                        callback.onSuccess(status.isScanning(), status.getCount() != null ? status.getCount() : 0);
                    }
                }
            }

            @Override
            public void onFailure(@NonNull Call<ApiResponse> call, @NonNull Throwable t) {
                callback.onError(new Exception(t.getMessage()));
            }
        };
    }
}
