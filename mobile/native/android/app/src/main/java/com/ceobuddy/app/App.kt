package com.ceobuddy.app

import android.app.Application
import com.ceobuddy.app.data.MobileRepository

/**
 * 进程级单例：持有仓库（OkHttp + 会话存储 + 设备身份）。界面层不直接触碰网络细节。
 */
class App : Application() {

    val repository: MobileRepository by lazy { MobileRepository(this) }

    override fun onCreate() {
        super.onCreate()
        instance = this
    }

    companion object {
        @Volatile
        private var instance: App? = null

        fun get(): App = requireNotNull(instance) { "App 尚未初始化" }
    }
}
