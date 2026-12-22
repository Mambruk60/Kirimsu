package com.kirimsu.app

import android.Manifest
import android.content.*
import android.content.pm.PackageManager
import android.database.Cursor
import android.media.MediaScannerConnection
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.*
import android.util.Log
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLConnection
import java.util.Collections
import org.json.JSONArray
import org.json.JSONObject

private const val MIME_APK = "application/vnd.android.package-archive"
// Hanya APK rilis resmi Kirimsu dari GitHub yang boleh diunduh lewat bridge.
private const val UPDATE_APK_URL_PREFIX =
  "https://github.com/Mambruk60/Kirimsu/releases/download/"
private const val UPDATE_MAX_REDIRECTS = 5

/**
 * Tentukan MIME dari ekstensi nama berkas. Dipakai untuk membuka APK dari
 * Riwayat (harus application/vnd.android.package-archive), MediaScanner,
 * dan berbagi APK aplikasi.
 */
internal fun mimeFromName(name: String): String {
  val fileName = name.substringAfterLast('/').substringAfterLast('\\')
  val ext = fileName.substringAfterLast('.', "").substringBefore('?').lowercase()
  return when (ext) {
    "apk" -> MIME_APK
    "pdf" -> "application/pdf"
    "png" -> "image/png"
    "jpg", "jpeg" -> "image/jpeg"
    "gif" -> "image/gif"
    "webp" -> "image/webp"
    "bmp" -> "image/bmp"
    "svg" -> "image/svg+xml"
    "txt", "log" -> "text/plain"
    "json" -> "application/json"
    "xml" -> "application/xml"
    "csv" -> "text/csv"
    "md" -> "text/markdown"
    "html", "htm" -> "text/html"
    "zip" -> "application/zip"
    "rar" -> "application/vnd.rar"
    "7z" -> "application/x-7z-compressed"
    "tar" -> "application/x-tar"
    "gz" -> "application/gzip"
    "mp3" -> "audio/mpeg"
    "wav" -> "audio/wav"
    "ogg" -> "audio/ogg"
    "flac" -> "audio/flac"
    "m4a" -> "audio/mp4"
    "aac" -> "audio/aac"
    "mp4" -> "video/mp4"
    "mkv" -> "video/x-matroska"
    "webm" -> "video/webm"
    "avi" -> "video/x-msvideo"
    "mov" -> "video/quicktime"
    "3gp" -> "video/3gpp"
    "doc" -> "application/msword"
    "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    "xls" -> "application/vnd.ms-excel"
    "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    "ppt" -> "application/vnd.ms-powerpoint"
    "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    "epub" -> "application/epub+zip"
    else -> URLConnection.guessContentTypeFromName(fileName) ?: "application/octet-stream"
  }
}

class MainActivity : TauriActivity() {
  private var multicastLock: WifiManager.MulticastLock? = null
  private var wifiLock: WifiManager.WifiLock? = null
  private var wakeLock: PowerManager.WakeLock? = null
  // Status gabungan penentu hidup/matinya KirimsuService. Service (dan
  // notifikasi foreground-nya) hanya berjalan selama discovery atau transfer
  // aktif, bukan sejak aplikasi dibuka. Ditulis dari thread WebView (bridge)
  // maupun UI thread, jadi aman dibaca-tulis sebagai @Volatile.
  @Volatile private var discoveryActive = false
  @Volatile private var transferActive = false
  // Mencerminkan niat start terakhir dari updateServiceHold; service juga
  // dapat berhenti sendiri (mis. timeout FGS dataSync di Android 15+).
  @Volatile private var serviceRunning = false
  // True saat peluncuran pertama masih menunggu hasil izin runtime, lalu
  // pengaturan "Akses Semua File" / "Instal aplikasi tidak dikenal" dibuka
  // dari callback-nya (lihat bawah). Nilai ini juga dipulihkan dari
  // savedInstanceState / SharedPreferences: activity bisa dibuat ulang saat
  // dialog izin tampil (config change, "Don't keep activities", proses mati)
  // sehingga field saja tidak cukup.
  private var pendingManageStorageAfterPermissions = false
  private var pendingUnknownSourcesAfterPermissions = false
  // WebView aktif. Dipakai ShareItBridge untuk mengirim hasil salinan
  // async kembali ke JavaScript lewat evaluateJavascript di UI thread.
  // Di-null-kan saat activity berakhir.
  @Volatile private var webView: WebView? = null
  // Jalur berkas hasil share sheet aplikasi lain yang sudah selesai disalin
  // ke cache. Thread-safe karena diisi dari thread latar dan diambil dari
  // thread WebView (takeSharedFiles).
  private val sharedFilePaths = Collections.synchronizedList(mutableListOf<String>())
  // Sidik jari intent share terakhir, dipakai untuk mencegah berkas yang sama
  // diproses ulang saat activity dibuat ulang (onCreate menerima intent awal
  // yang sama). Tidak menahan share baru lewat onNewIntent.
  @Volatile private var lastShareSignature: String = ""
  // True bila penyalinan berkas share selesai sebelum WebView siap.
  @Volatile private var pendingSharedNotify = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Pulihkan penantian izin/pengaturan dari instance sebelumnya.
    pendingManageStorageAfterPermissions =
      savedInstanceState?.getBoolean(KEY_PENDING_MANAGE_STORAGE, false) == true ||
        getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
          .getBoolean("pending_manage_storage_v1", false)
    pendingUnknownSourcesAfterPermissions =
      savedInstanceState?.getBoolean(KEY_PENDING_UNKNOWN_SOURCES, false) == true ||
        getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
          .getBoolean("pending_unknown_sources_v1", false)

    // Pulihkan berkas share yang belum diambil frontend + sidik jari intent
    // terakhir agar intent awal tidak disalin ulang saat activity dibuat ulang.
    lastShareSignature = savedInstanceState?.getString(KEY_LAST_SHARE_SIG) ?: ""
    try {
      savedInstanceState?.getStringArrayList(KEY_PENDING_SHARED_FILES)?.let { saved ->
        synchronized(sharedFilePaths) {
          sharedFilePaths.clear()
          sharedFilePaths.addAll(saved)
        }
      }
    } catch (e: Exception) {
      // Abaikan: daftar share bisa diambil ulang lewat share berikutnya.
    }

    // Tangani intent share sheet aplikasi lain. Saat activity dibuat ulang
    // dengan intent awal yang sama, sidik jari mencegah penyalinan ganda.
    try {
      val shareSignature = sharedIntentSignature(intent)
      if (shareSignature != null &&
          !(savedInstanceState != null && shareSignature == lastShareSignature)) {
        handleSharedIntent(intent)
      }
    } catch (e: Exception) {
      Log.e("Kirimsu", "onCreate gagal memproses intent share", e)
    }

    // Seluruh izin yang dibutuhkan diminta SEKALI pada peluncuran pertama
    // setelah instalasi baru, lalu disimpan sebagai default lewat
    // SharedPreferences agar tidak ada prompt berulang pada launch
    // berikutnya - termasuk bila pengguna menekan tolak / menutup dialog.
    // Izin runtime yang diminta sekaligus:
    // - NEARBY_WIFI_DEVICES (Android 13+): perangkat Wi-Fi terdekat agar
    //   broadcast UDP lokal tidak dibatasi OS.
    // - POST_NOTIFICATIONS (Android 13+): notifikasi foreground service.
    // - ACCESS_LOCAL_NETWORK (Android 17 / API 37+): akses jaringan lokal.
    // "Akses Semua File" (Android 11+) dan "Instal aplikasi tidak dikenal"
    // (Android 8+) bukan izin runtime, jadi dibuka lewat halaman Pengaturan
    // sistem setelah dialog runtime selesai, masing-masing sekali.
    try {
      val prefs = getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
      if (!prefs.getBoolean("permissions_asked_v1", false)) {
        // Tandai SEBELUM prompt tampil: walau aplikasi dimatikan di tengah
        // dialog, prompt tidak akan muncul lagi secara otomatis.
        prefs.edit().putBoolean("permissions_asked_v1", true).commit()

        val permissions = missingRuntimePermissions().toMutableList()
        val needsManageStorage =
          Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()
        val needsUnknownSources =
          Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()
        if (permissions.isNotEmpty()) {
          // Dialog izin runtime dan halaman Pengaturan tidak boleh berebut
          // tampil dalam onCreate yang sama: halaman Pengaturan dibuka
          // dari onRequestPermissionsResult setelah pengguna menjawab.
          pendingManageStorageAfterPermissions = needsManageStorage
          pendingUnknownSourcesAfterPermissions = needsUnknownSources
          if (needsManageStorage) {
            // Simpan juga ke disk: activity bisa dibuat ulang sebelum
            // callback izin kembali.
            prefs.edit().putBoolean(PREF_PENDING_MANAGE_STORAGE, true).apply()
          }
          if (needsUnknownSources) {
            prefs.edit().putBoolean(PREF_PENDING_UNKNOWN_SOURCES, true).apply()
          }
          requestPermissions(permissions.toTypedArray(), 1001)
        } else {
          runFirstLaunchSettings(needsManageStorage, needsUnknownSources)
        }
      }
      // Bila flag sudah ter-set: tanpa prompt apa pun (perilaku lama yang
      // selalu meminta izin di setiap launch sengaja dihilangkan).
    } catch (e: Exception) {
      // Abaikan: kegagalan membaca flag tidak boleh menggagalkan launch;
      // izin masih bisa diberikan manual dari Pengaturan sistem / UI.
    }

    // Tahan MulticastLock agar pengumuman broadcast UDP dari perangkat
    // desktop benar-benar dikirimkan ke aplikasi ini oleh chipset Wi-Fi.
    // Tanpa lock ini, banyak ponsel membuang paket broadcast/multicast.
    try {
      val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
      multicastLock = wifi.createMulticastLock("kirimsu-discovery").apply {
        setReferenceCounted(false)
        acquire()
      }
    } catch (e: Exception) {
      // Discovery tetap bisa bekerja oportunistik tanpa lock.
    }

    // KirimsuService tidak dimulai di sini. Frontend menyalakannya lewat
    // bridge hanya saat dibutuhkan (setDiscoveryActive / setTransferActive
    // -> updateServiceHold), sehingga tidak ada notifikasi foreground
    // persisten sejak aplikasi dibuka.

    // WebView di Android biasanya melaporkan env(safe-area-inset-*) = 0,
    // sehingga navigasi bawah aplikasi tertutup bilah navigasi sistem.
    // Beri padding bawah setinggi bilah navigasi agar tab selalu terlihat.
    val root = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      view.updatePadding(top = bars.top, bottom = bars.bottom)
      insets
    }
    ViewCompat.requestApplyInsets(root)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    try {
      handleSharedIntent(intent)
    } catch (e: Exception) {
      Log.e("Kirimsu", "onNewIntent gagal memproses intent share", e)
    }
  }

  /**
   * Kumpulkan izin runtime yang belum diberikan. Konstanta API 37 hanya
   * disentuh setelah pengecekan Build.VERSION.SDK_INT agar aman di perangkat
   * lama.
   */
  private fun missingRuntimePermissions(): Array<String> {
    val permissions = mutableListOf<String>()
    if (Build.VERSION.SDK_INT >= 33) {
      if (checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES) !=
          PackageManager.PERMISSION_GRANTED) {
        permissions.add(Manifest.permission.NEARBY_WIFI_DEVICES)
      }
      if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
          PackageManager.PERMISSION_GRANTED) {
        permissions.add(Manifest.permission.POST_NOTIFICATIONS)
      }
    }
    if (Build.VERSION.SDK_INT >= 37) {
      if (checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) !=
          PackageManager.PERMISSION_GRANTED) {
        permissions.add(Manifest.permission.ACCESS_LOCAL_NETWORK)
      }
    }
    return permissions.toTypedArray()
  }

  /**
   * Buka halaman Pengaturan "Akses Semua File" dan "Instal aplikasi tidak
   * dikenal" pada peluncuran pertama. Masing-masing punya flag SharedPreferences
   * agar tidak dibuka berulang / loop.
   */
  private fun runFirstLaunchSettings(needsManageStorage: Boolean, needsUnknownSources: Boolean) {
    try {
      val prefs = getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
      var openStorage = false
      var openUnknown = false
      val editor = prefs.edit()
      if (needsManageStorage &&
          !prefs.getBoolean(PREF_AUTO_MANAGE_STORAGE_DONE, false)) {
        editor.putBoolean(PREF_AUTO_MANAGE_STORAGE_DONE, true)
        openStorage = true
      }
      if (needsUnknownSources &&
          !prefs.getBoolean(PREF_AUTO_UNKNOWN_SOURCES_DONE, false)) {
        editor.putBoolean(PREF_AUTO_UNKNOWN_SOURCES_DONE, true)
        openUnknown = true
      }
      editor.apply()
      if (openStorage) {
        openManageStorageSettingsOnFirstLaunch()
      }
      if (openUnknown) {
        openUnknownSourcesSettingsOnFirstLaunch()
      }
    } catch (e: Exception) {
      // Abaikan: pengguna masih bisa mengaktifkan izin lewat Pengaturan manual.
    }
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    // Lanjutan peluncuran pertama: setelah dialog izin runtime selesai
    // (apa pun hasilnya), buka Pengaturan "Akses Semua File" dan "Instal
    // aplikasi tidak dikenal" bila izin khusus itu juga belum diberikan.
    // Jangan andalkan field saja: activity bisa dibuat ulang saat dialog
    // tampil, jadi baca ulang penantian dari memori/disk dan hitung ulang
    // apakah halaman Pengaturan masih perlu.
    if (requestCode == 1001) {
      val prefs = getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
      val pendingStorage = pendingManageStorageAfterPermissions ||
        prefs.getBoolean(PREF_PENDING_MANAGE_STORAGE, false)
      val pendingUnknown = pendingUnknownSourcesAfterPermissions ||
        prefs.getBoolean(PREF_PENDING_UNKNOWN_SOURCES, false)
      pendingManageStorageAfterPermissions = false
      pendingUnknownSourcesAfterPermissions = false
      prefs.edit()
        .putBoolean(PREF_PENDING_MANAGE_STORAGE, false)
        .putBoolean(PREF_PENDING_UNKNOWN_SOURCES, false)
        .apply()
      val needsManageStorage = pendingStorage &&
        Build.VERSION.SDK_INT >= 30 &&
        !Environment.isExternalStorageManager()
      val needsUnknownSources = pendingUnknown &&
        Build.VERSION.SDK_INT >= 26 &&
        !packageManager.canRequestPackageInstalls()
      runFirstLaunchSettings(needsManageStorage, needsUnknownSources)
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    outState.putBoolean(KEY_PENDING_MANAGE_STORAGE, pendingManageStorageAfterPermissions)
    outState.putBoolean(KEY_PENDING_UNKNOWN_SOURCES, pendingUnknownSourcesAfterPermissions)
    outState.putString(KEY_LAST_SHARE_SIG, lastShareSignature)
    try {
      val pendingShared = synchronized(sharedFilePaths) { ArrayList(sharedFilePaths) }
      outState.putStringArrayList(KEY_PENDING_SHARED_FILES, pendingShared)
    } catch (e: Exception) {
      // Abaikan: state share opsional.
    }
    super.onSaveInstanceState(outState)
  }

  /**
   * Buka Pengaturan "Akses Semua File" khusus aplikasi ini.
   * Pola yang sama dengan ShareItBridge.openManageStorageSettings:
   * jalankan di UI thread dan coba intent lain bila intent pertama
   * tidak tersedia di perangkat.
   */
  private fun openManageStorageSettingsOnFirstLaunch() {
    try {
      runOnUiThread {
        try {
          val intent =
            Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
              data = Uri.parse("package:" + packageName)
            }
          startActivity(intent)
        } catch (e: Exception) {
          try {
            startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
          } catch (e2: Exception) {
            // Abaikan: pengguna masih bisa mengaktifkan akses semua file
            // kapan saja lewat Pengaturan sistem / tombol di UI aplikasi.
          }
        }
      }
    } catch (e: Exception) {
      // Abaikan kegagalan membuka pengaturan.
    }
  }

  /**
   * Buka Pengaturan "Instal aplikasi tidak dikenal" khusus aplikasi ini
   * (Android 8+). Fallback ke halaman detail aplikasi bila intent pertama
   * tidak tersedia.
   */
  private fun openUnknownSourcesSettingsOnFirstLaunch() {
    try {
      runOnUiThread {
        val intents = listOf(
          Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
            data = Uri.parse("package:" + packageName)
          },
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:" + packageName)
          }
        )
        for (intent in intents) {
          try {
            startActivity(intent)
            break
          } catch (e: Exception) {
            // Coba intent berikutnya.
          }
        }
      }
    } catch (e: Exception) {
      // Abaikan kegagalan membuka pengaturan.
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    webView.addJavascriptInterface(ShareItBridge(this), "ShareItAndroid")
    if (pendingSharedNotify) {
      // Salinan share selesai sebelum WebView siap: beri kesempatan halaman
      // memasang callback, lalu beri tahu ulang (aman bila belum terpasang).
      webView.postDelayed({
        try {
          webView.evaluateJavascript(SHARED_FILES_JS, null)
        } catch (e: Exception) {
          // Abaikan: frontend tetap dapat mengambil lewat takeSharedFiles().
        }
        pendingSharedNotify = false
      }, 1500)
    }
  }

  override fun onDestroy() {
    // Activity berakhir: matikan service foreground (notifikasinya ikut
    // hilang) sebelum melepas lock.
    discoveryActive = false
    transferActive = false
    try {
      stopService(Intent(this, KirimsuService::class.java))
    } catch (e: Exception) {
      // Abaikan.
    }
    serviceRunning = false
    try {
      multicastLock?.release()
    } catch (e: Exception) {
      // Lock sudah dilepas / tidak pernah didapat; abaikan.
    }
    multicastLock = null
    try {
      wifiLock?.release()
    } catch (e: Exception) {
      // Abaikan.
    }
    wifiLock = null
    try {
      wakeLock?.release()
    } catch (e: Exception) {
      // Abaikan.
    }
    wakeLock = null
    webView = null
    super.onDestroy()
  }

  /**
   * Ambil daftar URI dari intent share sheet: EXTRA_STREAM (Uri tunggal,
   * ArrayList, atau Array) dan clipData. Dedup dalam satu intent.
   */
  private fun collectSharedUris(intent: Intent, out: MutableSet<Uri>) {
    try {
      val extra: Any? = intent.extras?.get(Intent.EXTRA_STREAM)
      when (extra) {
        is Uri -> out.add(extra)
        is String -> Uri.parse(extra)?.let { out.add(it) }
        is ArrayList<*> -> {
          for (item in extra) {
            when (item) {
              is Uri -> out.add(item)
              is String -> Uri.parse(item)?.let { out.add(it) }
            }
          }
        }
        is Array<*> -> {
          for (item in extra) {
            when (item) {
              is Uri -> out.add(item)
              is String -> Uri.parse(item)?.let { out.add(it) }
            }
          }
        }
      }
    } catch (e: Exception) {
      Log.e("Kirimsu", "gagal membaca EXTRA_STREAM", e)
    }
    try {
      val clip = intent.clipData
      if (clip != null) {
        for (i in 0 until clip.itemCount) {
          val uri = clip.getItemAt(i).uri
          if (uri != null) {
            out.add(uri)
          }
        }
      }
    } catch (e: Exception) {
      Log.e("Kirimsu", "gagal membaca clipData", e)
    }
    try {
      val data = intent.data
      if (data != null &&
          (data.scheme == ContentResolver.SCHEME_CONTENT || data.scheme == "file")) {
        out.add(data)
      }
    } catch (e: Exception) {
      // Abaikan.
    }
  }

  private fun sharedIntentSignature(intent: Intent?): String? {
    if (intent == null) return null
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
      return null
    }
    val uris = LinkedHashSet<Uri>()
    collectSharedUris(intent, uris)
    if (uris.isEmpty()) return null
    return action + ":" + uris.joinToString("|") { it.toString() }
  }

  /**
   * Salin semua URI share ke cache/import di thread latar, lalu panggil
   * window.__kirimsuOnSharedFiles() di UI thread. Frontend mengambil daftar
   * path lewat takeSharedFiles().
   */
  private fun handleSharedIntent(intent: Intent?) {
    if (intent == null) return
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
      return
    }
    val uris = LinkedHashSet<Uri>()
    collectSharedUris(intent, uris)
    if (uris.isEmpty()) return
    lastShareSignature = action + ":" + uris.joinToString("|") { it.toString() }
    val uriStrings = uris.map { it.toString() }
    try {
      Thread {
        try {
          for (uriString in uriStrings) {
            val path = copyUriToCache(uriString)
            if (path != null) {
              sharedFilePaths.add(path)
            }
          }
        } catch (e: Exception) {
          Log.e("Kirimsu", "gagal menyalin berkas share", e)
        } finally {
          notifySharedFilesReady()
        }
      }.start()
    } catch (e: Exception) {
      Log.e("Kirimsu", "gagal memulai thread share", e)
    }
  }

  private fun notifySharedFilesReady() {
    try {
      runOnUiThread {
        try {
          val wv = webView
          if (wv != null) {
            wv.evaluateJavascript(SHARED_FILES_JS, null)
            pendingSharedNotify = false
          } else {
            pendingSharedNotify = true
          }
        } catch (e: Exception) {
          Log.e("Kirimsu", "notifySharedFilesReady gagal", e)
        }
      }
    } catch (e: Exception) {
      Log.e("Kirimsu", "notifySharedFilesReady gagal", e)
    }
  }

  /**
   * Salin streaming satu URI ke cacheDir/import dengan nama unik. Dipakai
   * bersama oleh copyToCache (bridge lama), copyToCacheAsync, dan berkas
   * dari share sheet. Mengembalikan path cache atau null bila gagal.
   */
  internal fun copyUriToCache(uriString: String): String? {
    Log.d("ShareItBridge", "copyToCache mulai uri=$uriString")
    var destFile: File? = null
    return try {
      val uri = Uri.parse(uriString)
      val rawName = queryDisplayName(uri) ?: "file"
      val safeName = sanitizeFileName(rawName)
      val importDir = File(applicationContext.cacheDir, "import")
      if (!importDir.exists()) {
        importDir.mkdirs()
      }
      destFile = uniqueFileIn(importDir, safeName)
      val input = applicationContext.contentResolver.openInputStream(uri) ?: return null
      val output = FileOutputStream(destFile)
      try {
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) {
            break
          }
          if (read > 0) {
            output.write(buffer, 0, read)
          }
        }
        output.flush()
      } finally {
        output.close()
        input.close()
      }
      Log.d("ShareItBridge", "copyToCache sukses dest=${destFile.absolutePath}")
      destFile.absolutePath
    } catch (e: Exception) {
      Log.e("ShareItBridge", "copyToCache gagal uri=$uriString", e)
      val partial: File? = destFile
      if (partial != null && partial.exists()) {
        partial.delete()
      }
      null
    }
  }

  private fun queryDisplayName(uri: Uri): String? {
    var cursor: Cursor? = null
    try {
      cursor = applicationContext.contentResolver.query(
        uri,
        arrayOf(OpenableColumns.DISPLAY_NAME),
        null,
        null,
        null
      )
      if (cursor != null && cursor.moveToFirst()) {
        val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (index >= 0) {
          val value: String? = cursor.getString(index)
          if (!value.isNullOrEmpty()) {
            return value
          }
        }
      }
    } catch (e: Exception) {
      // Gagal query: pemanggil memakai nama fallback.
    } finally {
      cursor?.close()
    }
    return null
  }

  internal fun sanitizeFileName(raw: String): String {
    val withoutDirs = raw.substringAfterLast('/').substringAfterLast('\\')
    val sanitized = withoutDirs.map { ch ->
      if (ch == '/' || ch == '\\' || ch == ':' || ch == '*' || ch == '?' || ch == '"' ||
        ch == '<' || ch == '>' || ch == '|' || ch.code < 32
      ) {
        '_'
      } else {
        ch
      }
    }.joinToString("")
    val trimmed = sanitized.trim().trim('.').trim()
    return if (trimmed.isEmpty()) "file" else trimmed
  }

  @Synchronized
  private fun uniqueFileIn(dir: File, fileName: String): File {
    val candidate = File(dir, fileName)
    if (!candidate.exists()) {
      return candidate
    }
    val dot = fileName.lastIndexOf('.')
    val stem = if (dot > 0) fileName.substring(0, dot) else fileName
    val ext = if (dot > 0) fileName.substring(dot) else ""
    var counter = 1
    while (true) {
      val next = File(dir, "$stem ($counter)$ext")
      if (!next.exists()) {
        return next
      }
      counter++
    }
  }

  /**
   * Tahan WifiLock (latency rendah) + WakeLock selama transfer aktif,
   * dipanggil dari frontend lewat bridge saat progress berjalan.
   * Tanpa ini, Wi-Fi hemat daya dapat memperlambat/memutus transfer
   * besar ketika layar mati. Status yang sama juga menahan
   * KirimsuService tetap hidup selama transfer berlangsung.
   */
  fun setTransferActive(active: Boolean) {
    transferActive = active
    updateServiceHold()
    try {
      val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
      if (wifiLock == null) {
        val mode = if (Build.VERSION.SDK_INT >= 29) {
          WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
          WifiManager.WIFI_MODE_FULL
        }
        wifiLock = wifi.createWifiLock(mode, "kirimsu:transfer").apply {
          setReferenceCounted(false)
        }
      }
      if (active) {
        if (wifiLock?.isHeld != true) wifiLock?.acquire()
      } else {
        wifiLock?.release()
      }
    } catch (e: Exception) {
      // Abaikan: transfer tetap bisa berjalan tanpa lock.
    }
    try {
      val pm = applicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
      if (wakeLock == null) {
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kirimsu:transfer").apply {
          setReferenceCounted(false)
        }
      }
      if (active) {
        if (wakeLock?.isHeld != true) wakeLock?.acquire()
      } else {
        wakeLock?.release()
      }
    } catch (e: Exception) {
      // Abaikan.
    }
  }

  /**
   * Discovery (mencari perangkat / terlihat di radar) aktif atau tidak.
   * Dipanggil frontend lewat bridge ShareItAndroid.setDiscoveryActive.
   */
  fun setDiscoveryActive(active: Boolean) {
    discoveryActive = active
    updateServiceHold()
  }

  /**
   * Satu-satunya tempat yang memutuskan KirimsuService hidup atau mati.
   * Service dibutuhkan bila discovery ATAU transfer aktif; selain itu
   * dihentikan supaya notifikasi foreground tidak menetap saat aplikasi
   * diam. Disinkronkan karena dipanggil dari thread WebView (bridge)
   * maupun UI thread.
   */
  @Synchronized
  private fun updateServiceHold() {
    if (discoveryActive || transferActive) {
      if (!serviceRunning) {
        try {
          // startForegroundService: KirimsuService wajib dan memang
          // langsung memanggil startForeground di onCreate-nya.
          ContextCompat.startForegroundService(
            this,
            Intent(this, KirimsuService::class.java)
          )
          serviceRunning = true
        } catch (e: Exception) {
          // Android 12+ membatasi start FGS dari background. Biarkan
          // serviceRunning=false agar dicoba lagi saat kondisi memungkinkan.
        }
      }
    } else {
      try {
        // Aman dipanggil walau service sebenarnya tidak berjalan.
        stopService(Intent(this, KirimsuService::class.java))
      } catch (e: Exception) {
        // Abaikan.
      }
      serviceRunning = false
    }
  }

  class ShareItBridge(private val activity: MainActivity) {
    // Mencegah dua unduhan pembaruan berjalan bersamaan dan menimpa berkas
    // yang sama di cacheDir/update.
    private var updateDownloading = false

    @JavascriptInterface
    fun resolvePath(uriString: String): String? {
      return try {
        val uri = Uri.parse(uriString)
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) {
          uri.path?.takeIf { it.isNotEmpty() && File(it).exists() }
        } else {
          resolveContentPath(uri)
        }
      } catch (e: Exception) {
        null
      }
    }

    private fun resolveContentPath(uri: Uri): String? {
      val docId: String? = try {
        DocumentsContract.getDocumentId(uri)
      } catch (e: Exception) {
        null
      }
      if (docId != null) {
        if (docId.startsWith("primary:")) {
          val relative = docId.removePrefix("primary:")
          val root = Environment.getExternalStorageDirectory().absolutePath
          val candidate = if (relative.isEmpty()) root else "$root/$relative"
          if (File(candidate).exists()) {
            return candidate
          }
        } else if (docId.startsWith("raw:")) {
          val candidate = docId.removePrefix("raw:")
          if (candidate.isNotEmpty() && File(candidate).exists()) {
            return candidate
          }
        } else {
          val colon = docId.indexOf(':')
          if (colon > 0) {
            val prefix = docId.substring(0, colon)
            val idPart = docId.substring(colon + 1)
            val collection: Uri? = when (prefix) {
              "image" -> MediaStore.Images.Media.EXTERNAL_CONTENT_URI
              "video" -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI
              "audio" -> MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
              "file" -> MediaStore.Files.getContentUri("external")
              else -> null
            }
            if (collection != null && idPart.isNotEmpty() && idPart.all { it.isDigit() }) {
              val dataPath = queryDataColumn(collection, "_id=?", arrayOf(idPart))
              if (dataPath != null && File(dataPath).exists()) {
                return dataPath
              }
            }
          }
        }
      }
      val directPath = queryDataColumn(uri, null, null)
      if (directPath != null && File(directPath).exists()) {
        return directPath
      }
      return null
    }

    private fun queryDataColumn(uri: Uri, selection: String?, selectionArgs: Array<String>?): String? {
      var cursor: Cursor? = null
      try {
        cursor = activity.contentResolver.query(uri, arrayOf("_data"), selection, selectionArgs, null)
        if (cursor != null && cursor.moveToFirst()) {
          val index = cursor.getColumnIndex("_data")
          if (index >= 0) {
            val value: String? = cursor.getString(index)
            if (!value.isNullOrEmpty()) {
              return value
            }
          }
        }
      } catch (e: Exception) {
        // Gagal query: pemanggil melanjutkan ke strategi lain / null.
      } finally {
        cursor?.close()
      }
      return null
    }

    @JavascriptInterface
    fun copyToCache(uriString: String): String? {
      return activity.copyUriToCache(uriString)
    }

    /**
     * Versi non-blocking dari copyToCache: penyalinan file besar tidak
     * boleh berjalan di thread WebView karena membekukan UI tepat setelah
     * file picker ditutup. Logika salin (streaming 64 KiB, pembersihan file
     * parsial saat gagal) sama persis dengan copyToCache.
     * Kontrak frontend: hasil dikirim ke
     * window.__kirimsuCopyResult(callbackId, pathOrNull) saat selesai.
     * Mengembalikan true bila job berhasil dimulai, false bila tidak.
     */
    @JavascriptInterface
    fun copyToCacheAsync(uriString: String, callbackId: String): Boolean {
      return try {
        Thread {
          val path = copyToCache(uriString)
          postCopyResult(callbackId, path)
        }.start()
        true
      } catch (e: Exception) {
        Log.e("ShareItBridge", "copyToCacheAsync gagal memulai uri=$uriString", e)
        false
      }
    }

    /**
     * Kirim hasil salinan ke WebView di UI thread. callbackId dan path
     * di-quote lewat JSONObject.quote agar aman dimasukkan ke kode JS;
     * path null dikirim sebagai literal null.
     */
    private fun postCopyResult(callbackId: String, path: String?) {
      val pathLiteral = if (path != null) JSONObject.quote(path) else "null"
      val js = "window.__kirimsuCopyResult(" +
        JSONObject.quote(callbackId) + "," + pathLiteral + ");"
      activity.runOnUiThread {
        try {
          activity.webView?.evaluateJavascript(js, null)
        } catch (e: Exception) {
          // WebView sudah hancur / tidak siap: hasil salinan tetap ada di cache.
          Log.e("ShareItBridge", "postCopyResult gagal", e)
        }
      }
    }

    /**
     * Beri tahu MediaScanner agar berkas yang diterima muncul di Galeri /
     * Files. Tidak pernah melempar ke WebView.
     */
    @JavascriptInterface
    fun scanFile(pathString: String) {
      try {
        if (pathString.isEmpty()) return
        val mime = mimeFromName(pathString)
        MediaScannerConnection.scanFile(
          activity.applicationContext,
          arrayOf(pathString),
          arrayOf(mime),
          null
        )
      } catch (e: Exception) {
        Log.e("ShareItBridge", "scanFile gagal path=$pathString", e)
      }
    }

    /**
     * Bagikan APK aplikasi ini sendiri (base + split bila ada) lewat share
     * sheet. APK disalin streaming ke cacheDir/shared/Kirimsu-v<versi>.apk.
     * Nilai balik: "ok" atau "error:...".
     */
    @JavascriptInterface
    fun shareAppApk(): String {
      return try {
        val appInfo = activity.applicationInfo
        val sourceDir = appInfo.sourceDir
        if (sourceDir.isNullOrEmpty()) {
          return "error:APK aplikasi tidak ditemukan."
        }
        val versionName = try {
          activity.packageManager.getPackageInfo(activity.packageName, 0).versionName ?: "app"
        } catch (e: Exception) {
          "app"
        }
        val safeVersion = activity.sanitizeFileName(versionName).ifEmpty { "app" }
        val sharedDir = File(activity.applicationContext.cacheDir, "shared")
        if (!sharedDir.exists()) {
          sharedDir.mkdirs()
        }
        val baseDest = File(sharedDir, "Kirimsu-v$safeVersion.apk")
        copyFileStreaming(File(sourceDir), baseDest)
        val providerAuthority = activity.packageName + ".fileprovider"
        val uris = ArrayList<Uri>()
        uris.add(FileProvider.getUriForFile(activity, providerAuthority, baseDest))

        val splits = appInfo.splitSourceDirs
        if (splits != null) {
          var index = 1
          for (splitPath in splits) {
            if (splitPath.isNullOrEmpty()) continue
            val splitFile = File(splitPath)
            if (!splitFile.exists()) continue
            val splitDest = File(sharedDir, "Kirimsu-v$safeVersion-split$index.apk")
            copyFileStreaming(splitFile, splitDest)
            uris.add(FileProvider.getUriForFile(activity, providerAuthority, splitDest))
            index++
          }
        }

        activity.runOnUiThread {
          try {
            val send = if (uris.size > 1) {
              Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                type = MIME_APK
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                val clip = ClipData.newRawUri("Kirimsu", uris[0])
                for (i in 1 until uris.size) {
                  clip.addItem(ClipData.Item(uris[i]))
                }
                clipData = clip
              }
            } else {
              Intent(Intent.ACTION_SEND).apply {
                type = MIME_APK
                putExtra(Intent.EXTRA_STREAM, uris[0])
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                clipData = ClipData.newRawUri("Kirimsu", uris[0])
              }
            }
            val chooser = Intent.createChooser(send, null).apply {
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(chooser)
          } catch (e: Exception) {
            Log.e("ShareItBridge", "shareAppApk gagal membuka chooser", e)
          }
        }
        "ok"
      } catch (e: Exception) {
        Log.e("ShareItBridge", "shareAppApk gagal", e)
        "error:" + (e.message ?: e.javaClass.simpleName)
      }
    }

    private fun copyFileStreaming(source: File, dest: File) {
      val parent = dest.parentFile
      if (parent != null && !parent.exists()) {
        parent.mkdirs()
      }
      val tmp = File(parent, dest.name + ".tmp")
      try {
        FileInputStream(source).use { input ->
          FileOutputStream(tmp).use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              val read = input.read(buffer)
              if (read < 0) {
                break
              }
              if (read > 0) {
                output.write(buffer, 0, read)
              }
            }
            output.flush()
          }
        }
        if (dest.exists()) {
          dest.delete()
        }
        if (!tmp.renameTo(dest)) {
          FileInputStream(tmp).use { input ->
            FileOutputStream(dest).use { output ->
              input.copyTo(output)
            }
          }
          tmp.delete()
        }
      } catch (e: Exception) {
        if (tmp.exists()) {
          tmp.delete()
        }
        throw e
      }
    }

    /**
     * Unduh APK pembaruan dari rilis GitHub resmi lalu buka pemasang paket
     * tanpa chooser. Alur:
     * - "error:..." bila URL bukan dari prefix rilis resmi / tidak aman.
     * - "settings" bila izin "Instal aplikasi tidak dikenal" belum ada
     *   (halaman Pengaturan dibuka, unduhan belum dimulai).
     * - "started" bila unduhan dimulai di thread latar; hasil akhirnya
     *   dikirim ke window.__kirimsuUpdateEvent("ready" | "settings" |
     *   "error:<pesan>").
     */
    @JavascriptInterface
    fun startApkUpdate(url: String): String {
      if (!isValidUpdateUrl(url)) {
        return "error:Tautan pembaruan tidak valid."
      }
      return try {
        // Izin pemasangan dicek sebelum mengunduh agar tidak membuang kuota.
        if (Build.VERSION.SDK_INT >= 26 &&
            !activity.packageManager.canRequestPackageInstalls()) {
          openUnknownSourcesSettings()
          return "settings"
        }
        synchronized(this) {
          if (updateDownloading) {
            return "started"
          }
          updateDownloading = true
        }
        try {
          Thread {
            val updateDir = File(activity.applicationContext.cacheDir, "update")
            val apkFile = File(updateDir, "Kirimsu-update.apk")
            val partFile = File(updateDir, "Kirimsu-update.apk.part")
            try {
              // Bersihkan sisa unduhan lama sebelum mulai.
              if (updateDir.exists()) {
                val stale = updateDir.listFiles()
                if (stale != null) {
                  for (f in stale) {
                    try {
                      f.delete()
                    } catch (e: Exception) {
                      // Abaikan sisa berkas yang tidak bisa dihapus.
                    }
                  }
                }
              } else if (!updateDir.mkdirs() && !updateDir.exists()) {
                throw IOException("Gagal menyiapkan folder pembaruan")
              }
              downloadUpdateApk(url, partFile)
              if (apkFile.exists()) {
                apkFile.delete()
              }
              if (!partFile.renameTo(apkFile)) {
                throw IOException("Gagal menyelesaikan unduhan")
              }
              activity.runOnUiThread {
                finishUpdateInstall(apkFile)
              }
            } catch (e: Exception) {
              try {
                if (partFile.exists()) {
                  partFile.delete()
                }
              } catch (e2: Exception) {
                // Abaikan: berkas parsial akan dibersihkan pada unduhan berikutnya.
              }
              Log.e("ShareItBridge", "startApkUpdate gagal", e)
              sendUpdateEvent("error:" + shortUpdateError(e))
            } finally {
              synchronized(this) {
                updateDownloading = false
              }
            }
          }.apply { isDaemon = true }.start()
        } catch (e: Exception) {
          synchronized(this) {
            updateDownloading = false
          }
          Log.e("ShareItBridge", "startApkUpdate gagal memulai thread", e)
          return "error:Gagal memulai unduhan pembaruan."
        }
        "started"
      } catch (e: Exception) {
        Log.e("ShareItBridge", "startApkUpdate gagal", e)
        "error:" + shortUpdateError(e)
      }
    }

    /**
     * Validasi URL: wajib diawali prefix rilis resmi, tanpa spasi, tanda
     * kutip, atau karakter kontrol.
     */
    private fun isValidUpdateUrl(url: String): Boolean {
      if (url.length > 2048 || !url.startsWith(UPDATE_APK_URL_PREFIX)) {
        return false
      }
      for (ch in url) {
        if (ch.isWhitespace() || ch == '"' || ch == '\'' ||
            ch.code < 0x20 || ch.code == 0x7f) {
          return false
        }
      }
      return true
    }

    /**
     * Unduh APK streaming ke berkas .part. Redirect diikuti manual (maks.
     * 5 kali, wajib tetap HTTPS). Tidak pernah memuat seluruh APK ke memori.
     */
    private fun downloadUpdateApk(url: String, partFile: File) {
      var current = URL(url)
      var redirects = 0
      while (true) {
        val conn = current.openConnection() as HttpURLConnection
        try {
          conn.connectTimeout = 20_000
          conn.readTimeout = 60_000
          conn.instanceFollowRedirects = false
          conn.requestMethod = "GET"
          conn.setRequestProperty("User-Agent", "Kirimsu-Android-Update")
          conn.setRequestProperty(
            "Accept",
            "application/vnd.android.package-archive, application/octet-stream, */*"
          )
          val code = conn.responseCode
          if (code in 300..399) {
            val location = conn.getHeaderField("Location")
            if (location.isNullOrEmpty()) {
              throw IOException("Pengalihan tidak lengkap")
            }
            if (redirects >= UPDATE_MAX_REDIRECTS) {
              throw IOException("Terlalu banyak pengalihan")
            }
            val next = URL(current, location)
            if (next.protocol != "https") {
              throw IOException("Pengalihan bukan HTTPS")
            }
            current = next
            redirects++
            continue
          }
          if (code != HttpURLConnection.HTTP_OK) {
            throw IOException("HTTP $code")
          }
          var total = 0L
          conn.inputStream.use { input ->
            FileOutputStream(partFile).use { output ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                val read = input.read(buffer)
                if (read < 0) {
                  break
                }
                if (read > 0) {
                  output.write(buffer, 0, read)
                  total += read
                }
              }
              output.flush()
            }
          }
          if (total <= 0L) {
            throw IOException("Berkas pembaruan kosong")
          }
          return
        } finally {
          conn.disconnect()
        }
      }
    }

    /**
     * Dipanggil di UI thread setelah unduhan selesai: beri tahu frontend
     * "ready", lalu buka pemasang paket (atau Pengaturan bila izin belum ada).
     */
    private fun finishUpdateInstall(apkFile: File) {
      sendUpdateEvent("ready")
      if (Build.VERSION.SDK_INT >= 26 &&
          !activity.packageManager.canRequestPackageInstalls()) {
        openUnknownSourcesSettings()
        sendUpdateEvent("settings")
        return
      }
      try {
        val uri = FileProvider.getUriForFile(
          activity,
          activity.packageName + ".fileprovider",
          apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, MIME_APK)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
          clipData = ClipData.newRawUri("Kirimsu", uri)
        }
        activity.startActivity(intent)
      } catch (e: Exception) {
        Log.e("ShareItBridge", "finishUpdateInstall gagal membuka pemasang", e)
        sendUpdateEvent("error:Gagal membuka pemasang paket.")
      }
    }

    /**
     * Panggil window.__kirimsuUpdateEvent(status) di WebView lewat UI thread.
     * Status di-quote dengan JSONObject.quote agar aman masuk ke kode JS.
     */
    private fun sendUpdateEvent(status: String) {
      val js = "window.__kirimsuUpdateEvent && window.__kirimsuUpdateEvent(" +
        JSONObject.quote(status) + ");"
      activity.runOnUiThread {
        try {
          activity.webView?.evaluateJavascript(js, null)
        } catch (e: Exception) {
          Log.e("ShareItBridge", "sendUpdateEvent gagal", e)
        }
      }
    }

    private fun shortUpdateError(e: Exception): String {
      val raw = e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName
      val singleLine = raw.replace('\n', ' ').replace('\r', ' ').trim()
      return if (singleLine.length > 120) singleLine.substring(0, 120) else singleLine
    }

    private fun openUnknownSourcesSettings() {
      openSettingsOnUiThread(
        listOf(
          Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
            data = Uri.parse("package:" + activity.packageName)
          },
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:" + activity.packageName)
          }
        )
      )
    }

    /**
     * Ambil daftar path berkas share yang sudah selesai disalin, sebagai
     * JSON array (mis. ["/path/a"]), lalu kosongkan list.
     */
    @JavascriptInterface
    fun takeSharedFiles(): String {
      return try {
        val snapshot = ArrayList<String>()
        synchronized(activity.sharedFilePaths) {
          snapshot.addAll(activity.sharedFilePaths)
          activity.sharedFilePaths.clear()
        }
        val json = JSONArray()
        for (path in snapshot) {
          json.put(path)
        }
        json.toString()
      } catch (e: Exception) {
        Log.e("ShareItBridge", "takeSharedFiles gagal", e)
        "[]"
      }
    }

    @JavascriptInterface
    fun openFile(pathString: String): String? {
      return try {
        val file = File(pathString)
        if (!file.exists()) {
          return "notfound"
        }
        val mime = mimeFromName(file.name)
        val isApk = mime == MIME_APK || file.name.endsWith(".apk", ignoreCase = true)
        if (isApk && Build.VERSION.SDK_INT >= 26 &&
            !activity.packageManager.canRequestPackageInstalls()) {
          activity.runOnUiThread {
            try {
              val settingsIntent =
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                  data = Uri.parse("package:" + activity.packageName)
                }
              activity.startActivity(settingsIntent)
            } catch (e: Exception) {
              try {
                activity.startActivity(
                  Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:" + activity.packageName)
                  }
                )
              } catch (e2: Exception) {
                // Abaikan: pengguna masih bisa membuka Pengaturan manual.
              }
            }
          }
          return "error:Aktifkan izin 'Instal aplikasi tidak dikenal' untuk Kirimsu, lalu tekan Buka lagi."
        }
        val uri = FileProvider.getUriForFile(
          activity,
          activity.packageName + ".fileprovider",
          file
        )
        val resolvedMime = if (isApk) {
          MIME_APK
        } else if (mime != "application/octet-stream") {
          mime
        } else {
          activity.contentResolver.getType(uri) ?: mime
        }
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, resolvedMime)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
          clipData = ClipData.newRawUri("", uri)
        }
        if (isApk) {
          // APK: langsung ke pemasang paket, tanpa chooser.
          activity.runOnUiThread {
            try {
              activity.startActivity(intent)
            } catch (e: Exception) {
              Log.e("ShareItBridge", "openFile gagal membuka APK path=$pathString", e)
            }
          }
          return "ok"
        }
        val chooser = Intent.createChooser(intent, null).apply {
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.runOnUiThread {
          try {
            activity.startActivity(chooser)
          } catch (e: Exception) {
            Log.e("ShareItBridge", "openFile gagal path=$pathString", e)
          }
        }
        "ok"
      } catch (e: Exception) {
        Log.e("ShareItBridge", "openFile gagal path=$pathString", e)
        "error:" + (e.message ?: e.javaClass.simpleName)
      }
    }

    @JavascriptInterface
    fun setTransferActive(active: Boolean) {
      activity.setTransferActive(active)
    }

    /**
     * Kontrak untuk frontend: window.ShareItAndroid.setDiscoveryActive(boolean).
     * true saat discovery berjalan (perangkat mencari / terlihat), false saat
     * berhenti. Service foreground hanya hidup selama true (atau selama
     * transfer aktif lewat setTransferActive).
     */
    @JavascriptInterface
    fun setDiscoveryActive(active: Boolean) {
      activity.setDiscoveryActive(active)
    }

    /**
     * Kontrak untuk frontend: window.ShareItAndroid.wasTaskRemoved().
     * true bila sejak pembacaan terakhir pengguna menutup aplikasi dari
     * Recents (ditandai KirimsuService.onTaskRemoved). Flag selalu
     * di-reset setelah dibaca agar hanya dilaporkan sekali; pemanggilan
     * berikutnya false sampai task ditutup lagi. Dipakai frontend untuk
     * membersihkan room kirim tersimpan HANYA saat ditutup pengguna,
     * bukan saat proses dibunuh sistem.
     */
    @JavascriptInterface
    fun wasTaskRemoved(): Boolean {
      return try {
        val prefs = activity.getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
        val removed = prefs.getBoolean("task_removed_v1", false)
        if (removed) {
          prefs.edit().putBoolean("task_removed_v1", false).commit()
        }
        removed
      } catch (e: Exception) {
        Log.e("ShareItBridge", "wasTaskRemoved gagal", e)
        false
      }
    }

    @JavascriptInterface
    fun openManageStorageSettings() {
      try {
        activity.runOnUiThread {
          val intents: List<Intent> = listOf(
            Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
              data = Uri.parse("package:" + activity.packageName)
            },
            Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
              data = Uri.parse("package:" + activity.packageName)
            }
          )
          for (intent in intents) {
            try {
              activity.startActivity(intent)
              break
            } catch (e: Exception) {
              // Coba intent berikutnya.
            }
          }
        }
      } catch (e: Exception) {
        // Abaikan kegagalan membuka pengaturan.
      }
    }

    /**
     * Minta ulang izin setelah pengguna pernah menolak: jalur pemulihan
     * manual dari UI (flag "permissions_asked_v1" hanya mengatur prompt
     * otomatis di onCreate, aksi ini boleh meminta kapan saja).
     * Urutan: "Akses Semua File" -> Pengaturan; "Instal aplikasi tidak
     * dikenal" -> Pengaturan; izin runtime Android 13+ / 17+ -> dialog
     * bila masih bisa, atau Pengaturan aplikasi bila ditolak permanen.
     * Nilai balik untuk frontend: "settings" (halaman Pengaturan dibuka),
     * "requested" (dialog izin runtime diminta), atau "ok" (sudah beres /
     * tidak ada yang bisa diminta).
     */
    @JavascriptInterface
    fun requestPermissionsAgain(): String {
      return try {
        // 1. "Akses Semua File" (Android 11+) bukan izin runtime: buka
        // halaman Pengaturan, dengan intent cadangan seperti
        // openManageStorageSettings.
        if (Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()) {
          openSettingsOnUiThread(
            listOf(
              Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                data = Uri.parse("package:" + activity.packageName)
              },
              Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION),
              Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:" + activity.packageName)
              }
            )
          )
          return "settings"
        }
        // 2. "Instal aplikasi tidak dikenal" (Android 8+) juga bukan izin
        // runtime: buka halaman Pengaturan khusus paket ini.
        if (Build.VERSION.SDK_INT >= 26 &&
            !activity.packageManager.canRequestPackageInstalls()) {
          openSettingsOnUiThread(
            listOf(
              Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:" + activity.packageName)
              },
              Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:" + activity.packageName)
              }
            )
          )
          return "settings"
        }
        // 3. Izin runtime Android 13+ / 17+ yang masih belum diberikan.
        val missing = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 33) {
          if (activity.checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES) !=
              PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.NEARBY_WIFI_DEVICES)
          }
          if (activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
              PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS)
          }
        }
        if (Build.VERSION.SDK_INT >= 37) {
          if (activity.checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) !=
              PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.ACCESS_LOCAL_NETWORK)
          }
        }
        if (missing.isEmpty()) {
          return "ok"
        }
        // Flag peluncuran pertama di-set SEBELUM prompt otomatis tampil.
        // Bila belum ter-set, izin belum pernah diminta sama sekali:
        // shouldShowRequestPermissionRationale=false saat itu bukan
        // berarti "ditolak permanen", jadi tetap minta lewat dialog.
        val askedBefore = activity
          .getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
          .getBoolean("permissions_asked_v1", false)
        val permanentlyDenied = askedBefore && missing.any { perm ->
          !activity.shouldShowRequestPermissionRationale(perm)
        }
        if (permanentlyDenied) {
          openSettingsOnUiThread(
            listOf(
              Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:" + activity.packageName)
              }
            )
          )
          "settings"
        } else {
          activity.runOnUiThread {
            try {
              activity.requestPermissions(missing.toTypedArray(), 1001)
            } catch (e: Exception) {
              // Abaikan: pengguna masih bisa membuka Pengaturan manual.
            }
          }
          "requested"
        }
      } catch (e: Exception) {
        // Jangan pernah crash ke WebView; tidak ada aksi yang bisa dilakukan.
        Log.e("ShareItBridge", "requestPermissionsAgain gagal", e)
        "ok"
      }
    }

    /**
     * Buka intent pengaturan pertama yang tersedia di perangkat,
     * dijalankan di UI thread (pola sama dengan openManageStorageSettings).
     */
    private fun openSettingsOnUiThread(intents: List<Intent>) {
      activity.runOnUiThread {
        for (intent in intents) {
          try {
            activity.startActivity(intent)
            break
          } catch (e: Exception) {
            // Coba intent berikutnya.
          }
        }
      }
    }
  }

  companion object {
    // Kunci savedInstanceState untuk penantian "Akses Semua File".
    private const val KEY_PENDING_MANAGE_STORAGE = "pending_manage_storage"
    private const val KEY_PENDING_UNKNOWN_SOURCES = "pending_unknown_sources"
    private const val KEY_LAST_SHARE_SIG = "last_share_sig"
    private const val KEY_PENDING_SHARED_FILES = "pending_shared_files"
    private const val PREF_PENDING_MANAGE_STORAGE = "pending_manage_storage_v1"
    private const val PREF_PENDING_UNKNOWN_SOURCES = "pending_unknown_sources_v1"
    private const val PREF_AUTO_MANAGE_STORAGE_DONE = "auto_manage_storage_done_v1"
    private const val PREF_AUTO_UNKNOWN_SOURCES_DONE = "auto_unknown_sources_done_v1"
    private const val SHARED_FILES_JS =
      "window.__kirimsuOnSharedFiles && window.__kirimsuOnSharedFiles();"
  }
}
