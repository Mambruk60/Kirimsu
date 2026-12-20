package com.kirimsu.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Foreground service yang menjaga proses Kirimsu (dan thread discovery
 * Rust-nya) tetap hidup saat aplikasi di-background atau layar mati.
 * Tanpa ini, Android membekukan proses dan ponsel berhenti terlihat
 * di radar desktop. Service hanya dijalankan saat dibutuhkan oleh
 * MainActivity.updateServiceHold: selama discovery atau transfer aktif.
 *
 * Notifikasinya sengaja dibuat seminimal mungkin: channel IMPORTANCE_MIN
 * (tanpa suara/banner), silent, prioritas MIN, judul pendek, tanpa teks
 * isi. Bila izin POST_NOTIFICATIONS belum diberikan, Android menyembunyikan
 * notifikasi ini dari daftar notifikasi (hanya terlihat di Task Manager).
 * Di Android 12+ sistem tetap menampilkan chip kecil ikon aplikasi di
 * status bar selama service jalan; itu bawaan sistem dan tidak bisa
 * disembunyikan aplikasi.
 */
class KirimsuService : Service() {
  private var multicastLock: WifiManager.MulticastLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    val channelId = "kirimsu_status"
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      manager?.createNotificationChannel(
        NotificationChannel(
          channelId,
          "Kirimsu",
          NotificationManager.IMPORTANCE_MIN
        )
      )
    }
    val notification = NotificationCompat.Builder(this, channelId)
      .setSmallIcon(android.R.drawable.stat_sys_upload)
      .setContentTitle("Kirimsu aktif")
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setOngoing(true)
      .setShowWhen(false)
      .setVisibility(NotificationCompat.VISIBILITY_SECRET)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .build()
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(1, notification)
      }
    } catch (e: Exception) {
      // Android 12+ dapat melempar ForegroundServiceStartNotAllowedException
      // (mis. restart START_STICKY dari background); berhenti diam-diam
      // daripada membiarkan proses crash. Exception generik dipakai agar
      // aman di semua versi (kelasnya hanya ada sejak API 31).
      stopSelf()
      return
    }

    // Tahan MulticastLock dari sisi service agar broadcast UDP tetap
    // diterima walau activity sudah ditinggalkan pengguna.
    try {
      val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
      multicastLock = wifi.createMulticastLock("kirimsu-discovery").apply {
        setReferenceCounted(false)
        acquire()
      }
    } catch (e: Exception) {
      // Discovery tetap bisa bekerja oportunistik tanpa lock.
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    return START_STICKY
  }

  // stopWithTask=false di manifest: saat pengguna menutup aplikasi dari
  // Recents, sistem memanggil ini alih-alih langsung mematikan service.
  // Tandai di SharedPreferences agar frontend pada peluncuran berikutnya
  // bisa membedakan "ditutup pengguna" dari "dibunuh sistem" dan
  // membersihkan room kirim tersimpan hanya pada kasus pertama
  // (lihat ShareItBridge.wasTaskRemoved). commit() dipakai karena proses
  // bisa dimatikan sistem tepat setelah ini.
  override fun onTaskRemoved(rootIntent: Intent?) {
    try {
      getSharedPreferences("kirimsu_prefs", Context.MODE_PRIVATE)
        .edit()
        .putBoolean("task_removed_v1", true)
        .commit()
    } catch (e: Exception) {
      // Abaikan: kegagalan menulis flag tidak boleh menggagalkan shutdown.
    }
    super.onTaskRemoved(rootIntent)
  }

  // Android 15+ memberi batas waktu foreground service dataSync; sistem
  // memanggil ini sebelum menghentikannya. Berhenti dengan anggun
  // daripada diputus paksa oleh sistem.
  override fun onTimeout(startId: Int) {
    stopSelf(startId)
  }

  // Android 16+ memanggil overload dua argumen (startId, fgsType). Implementasi
  // bawaan platform untuk versi ini KOSONG dan tidak meneruskan ke versi satu
  // argumen di atas, jadi tanpa override ini service tidak berhenti dan proses
  // bisa crash (RemoteServiceException) setelah masa tenggang.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf(startId)
  }

  override fun onDestroy() {
    try {
      multicastLock?.release()
    } catch (e: Exception) {
      // Lock sudah dilepas / tidak pernah didapat; abaikan.
    }
    multicastLock = null
    super.onDestroy()
  }
}
