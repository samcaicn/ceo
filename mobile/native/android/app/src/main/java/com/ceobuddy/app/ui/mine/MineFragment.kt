package com.ceobuddy.app.ui.mine

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import androidx.appcompat.app.AlertDialog
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.App
import com.ceobuddy.app.BuildConfig
import com.ceobuddy.app.R
import com.ceobuddy.app.data.BootstrapPayload
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.databinding.FragmentMineBinding
import com.ceobuddy.app.update.FeedArtifact
import com.ceobuddy.app.update.FeedApp
import com.ceobuddy.app.update.FeedUpdater
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 我的：身份绑定、组织与分享码、钱包充值（原生 SDK 未接入时如实展示订单信息）、本机内容与环境。
 */
class MineFragment : Fragment() {

    private var _binding: FragmentMineBinding? = null
    private val binding get() = requireNotNull(_binding)

    private val repo by lazy { App.get().repository }
    private val updater by lazy { FeedUpdater.get(requireContext()) }
    private var payload: BootstrapPayload? = null
    private var channel: String = CHANNEL_WXPAY
    private var orderNo: String = ""
    /** 手动检查更新的待办：等用户授予「安装未知应用」后自动续装。 */
    private var pendingApp: FeedApp? = null
    private var pendingArtifact: FeedArtifact? = null

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentMineBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        binding.versionValue.text = getString(R.string.mine_version) + "：" + BuildConfig.VERSION_NAME
        binding.apiEnvValue.text = getString(R.string.mine_api_env) + "：" + repo.apiBase()
        binding.deviceValue.text = getString(R.string.mine_api_env) + " · 设备已匿名登记"

        binding.bindButton.setOnClickListener { bindPhone() }
        binding.ssoButton.setOnClickListener { ssoLogin() }
        binding.shareGenerate.setOnClickListener { generateShareCode() }
        binding.shareCopy.setOnClickListener { copyText(binding.shareCodeValue.text.toString()) }
        binding.joinButton.setOnClickListener { joinOrganization() }
        binding.channelWxpay.setOnClickListener { selectChannel(CHANNEL_WXPAY) }
        binding.channelAlipay.setOnClickListener { selectChannel(CHANNEL_ALIPAY) }
        binding.rechargeButton.setOnClickListener { recharge() }
        binding.orderStatusButton.setOnClickListener { queryOrder() }
        binding.clearLocalButton.setOnClickListener {
            repo.clearLocalContent()
            renderLocalContent()
        }
        binding.updateStatus.text =
            getString(R.string.mine_update_source) + "：" + FeedUpdater.DEFAULT_BASE_URL
        binding.updateButton.setOnClickListener { checkUpdate() }

        selectChannel(CHANNEL_WXPAY)
        load()
    }

    override fun onResume() {
        super.onResume()
        val app = pendingApp
        val artifact = pendingArtifact
        if (app != null && artifact != null && updater.canInstallPackages()) {
            pendingApp = null
            pendingArtifact = null
            downloadAndInstall(app, artifact)
            return
        }
        if (payload != null) load()
    }

    private fun load() {
        viewLifecycleOwner.lifecycleScope.launch {
            val data = runCatching { repo.bootstrap().payload }.getOrNull() ?: return@launch
            payload = data
            binding.identityStatus.text = if (repo.isLoggedIn) {
                getString(R.string.mine_bind_phone) + "：已绑定"
            } else {
                getString(R.string.guest)
            }
            binding.walletBalance.text =
                getString(R.string.mine_wallet_balance) + "\n" + data.wallet.balanceFen
            binding.walletToday.text =
                getString(R.string.mine_wallet_today) + "\n" + data.wallet.todayRemainingFen

            val names = data.organizations.map { it.name }
            binding.orgSpinner.adapter = ArrayAdapter(
                requireContext(),
                android.R.layout.simple_spinner_dropdown_item,
                names.ifEmpty { listOf(getString(R.string.guest)) },
            )
            renderLocalContent()
        }
    }

    private fun renderLocalContent() {
        val data = payload
        val favNames = repo.favorites().mapNotNull { id ->
            data?.capabilities?.firstOrNull { it.id == id }?.name ?: id
        }
        binding.favoritesValue.text = getString(R.string.mine_favorites) + "：" +
            if (favNames.isEmpty()) "—" else favNames.joinToString("、")
        val recent = repo.recent().joinToString("、") { it.name }
        binding.recentValue.text = getString(R.string.mine_recent) + "：" +
            if (recent.isBlank()) "—" else recent
    }

    private fun bindPhone() {
        val phone = binding.phoneInput.text.toString().trim()
        val code = binding.codeInput.text.toString().trim()
        if (!PHONE_PATTERN.matches(phone) || code.length != 6) {
            showMessage("请输入 11 位手机号与 6 位验证码")
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.bind(phone, code)) {
                is MobileRepository.Outcome.Ok -> {
                    showMessage("绑定成功")
                    load()
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun ssoLogin() {
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.sso("wechat")) {
                is MobileRepository.Outcome.Ok -> {
                    showMessage("登录成功")
                    load()
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun generateShareCode() {
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.generateShareCode()) {
                is MobileRepository.Outcome.Ok -> binding.shareCodeValue.text = r.value
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun joinOrganization() {
        val code = binding.joinCodeInput.text.toString().trim()
        if (code.length != 8) {
            showMessage("请输入 8 位邀请码")
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.joinOrganization(code)) {
                is MobileRepository.Outcome.Ok -> {
                    showMessage("已提交加入申请")
                    load()
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun selectChannel(value: String) {
        channel = value
        binding.channelWxpay.strokeWidth = if (value == CHANNEL_WXPAY) 4 else 0
        binding.channelAlipay.strokeWidth = if (value == CHANNEL_ALIPAY) 4 else 0
    }

    private fun recharge() {
        val amount = binding.amountInput.text.toString().trim().toIntOrNull()
        if (amount == null || amount <= 0) {
            showMessage("请输入充值金额（分）")
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.recharge(amount, channel)) {
                is MobileRepository.Outcome.Ok -> {
                    orderNo = r.value.orderNo
                    binding.orderInfo.isVisible = true
                    binding.orderInfo.text = "订单：${r.value.orderNo}\n支付参数：${r.value.codeUrl}"
                    binding.orderStatusButton.isVisible = true
                    binding.orderResult.isVisible = false
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun queryOrder() {
        if (orderNo.isBlank()) return
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.orderStatus(orderNo)) {
                is MobileRepository.Outcome.Ok -> {
                    binding.orderResult.isVisible = true
                    binding.orderResult.text = if (r.value) "已支付（以服务端回调为准）" else "未支付"
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun copyText(text: String) {
        if (text.isBlank()) return
        val manager = requireContext().getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        manager.setPrimaryClip(ClipData.newPlainText("CEOBuddy", text))
        showMessage("已复制")
    }

    private fun showMessage(message: String) {
        Snackbar.make(binding.root, message, Snackbar.LENGTH_SHORT).show()
    }

    // ---- 统一热更 feed（契约见 mobile/hotupdate/README.md）----

    /** 手动「检查更新」：有则弹确认框，无则一句话说明，任何失败都不打扰第二次尝试。 */
    private fun checkUpdate() {
        binding.updateButton.isEnabled = false
        binding.updateStatus.text = getString(R.string.update_state_checking)
        viewLifecycleOwner.lifecycleScope.launch {
            val current = FeedUpdater.installedVersion(requireContext())
            val result = updater.check(current)
            if (_binding == null) return@launch
            binding.updateButton.isEnabled = true
            val app = result.app
            val artifact = result.artifact
            if (result.available && app != null && artifact != null) {
                confirmInstall(current, app, artifact)
            } else {
                binding.updateStatus.text = getString(R.string.update_state_current)
                showMessage(describe(result.reason))
            }
        }
    }

    private fun describe(reason: String?): String = when (reason) {
        "up-to-date", "no-entry" -> getString(R.string.update_state_current)
        else -> "暂无可用更新"
    }

    private fun confirmInstall(current: String, app: FeedApp, artifact: FeedArtifact) {
        val body = getString(
            R.string.update_found_body,
            current,
            app.version,
            app.changelog.ifBlank { "—" },
        )
        AlertDialog.Builder(requireContext())
            .setTitle(R.string.update_found_title)
            .setMessage(body)
            .setNegativeButton(R.string.update_action_later, null)
            .setPositiveButton(R.string.update_action_download) { _, _ -> downloadAndInstall(app, artifact) }
            .show()
    }

    private fun downloadAndInstall(app: FeedApp, artifact: FeedArtifact) {
        binding.updateStatus.text = getString(R.string.update_state_downloading)
        viewLifecycleOwner.lifecycleScope.launch {
            try {
                // 先要权限，避免白下载；授权页回来后由 onResume 自动续上。
                if (!updater.canInstallPackages()) {
                    if (_binding == null) return@launch
                    pendingApp = app
                    pendingArtifact = artifact
                    binding.updateStatus.text = getString(R.string.update_need_install_permission)
                    AlertDialog.Builder(requireContext())
                        .setTitle(R.string.update_permission_title)
                        .setMessage(R.string.update_permission_message)
                        .setNegativeButton(R.string.update_action_later, null)
                        .setPositiveButton(R.string.update_action_grant) { _, _ ->
                            updater.requestInstallPermission(requireActivity())
                        }
                        .show()
                    return@launch
                }
                val apk = updater.download(artifact)
                if (_binding == null) return@launch
                val started = updater.install(apk)
                binding.updateStatus.text = if (started) {
                    // 安装器已拉起；标记目标版本，避免本次开机前反复提示。
                    updater.installedVersionTag = app.version
                    getString(R.string.update_state_current)
                } else {
                    getString(R.string.update_failed, "无法拉起安装器")
                }
            } catch (t: Throwable) {
                if (_binding == null) return@launch
                binding.updateStatus.text =
                    getString(R.string.update_failed, t.message ?: t.javaClass.simpleName)
            }
        }
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        private const val CHANNEL_WXPAY = "wxpay"
        private const val CHANNEL_ALIPAY = "alipay"
        private val PHONE_PATTERN = Regex("^1[3-9]\\d{9}$")
    }
}
