package com.cameronstorer.finsuma.subsonic.models

import androidx.annotation.Keep
import com.google.gson.annotations.SerializedName

@Keep
class ScanStatus {
    // Finsuma: the JSON key is "scanning"; without this Gson looked for "isScanning" and always read false.
    @SerializedName("scanning")
    var isScanning = false
    var count: Long? = null
}
