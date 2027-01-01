package com.ceobuddy.app.ui.mine

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.appcompat.app.AlertDialog
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.BootstrapPayload
import com.ceobuddy.app.data.MobileRepository
import com.ceobuddy.app.databinding.FragmentMineBinding
import com.ceobuddy.app.update.FeedArtifact
import com.ceobuddy.app.update.FeedApp
import com.ceobuddy.app.update.FeedUpdater
import com.ceobuddy.app.ui.bind.BindActivity
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.launch

/**
 * 我的：身份与今日额度、快捷功能宫格、组织与邀请、设置列表。
 * 交互按常见 App 的「我的」页组织：顶部身份卡（含额度与充值）、宫格入口、分组列表行。
 */
class MineFragment : Fragment() {

    private var _binding: FragmentMineBinding? = null
    private val binding get() = requireNotNull(_binding)

    private val repo by lazy { App.get().repository }
    private val updater by lazy { FeedUpdater.get(requireContext()) }
    private var payload: BootstrapPayload? = null
    private var channel: String = CHANNEL_WXPAY
    private var orderNo: String = ""

    /** 当前选中的充值档位（分）。默认 ¥30，与 H5 同口径。 */
    private var amountFen: Int = TIER_30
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
        binding.accountRow.setOnClickListener { onAccountClicked() }
        binding.quickFavorites.setOnClickListener { showFavorites() }
        binding.quickRecent.setOnClickListener { showRecent() }
        binding.quickUpdate.setOnClickListener { checkUpdate() }
        binding.quickRefresh.setOnClickListener { refreshData() }
        binding.localRow.setOnClickListener { showLocalContent() }
        binding.updateRow.setOnClickListener { checkUpdate() }
        binding.logoutRow.setOnClickListener { confirmLogout() }

        binding.shareGenerate.setOnClickListener { generateShareCode() }
        binding.shareCopy.setOnClickListener { copyText(binding.shareCodeValue.text.toString()) }
        binding.joinButton.setOnClickListener { joinOrganization() }
        binding.tier30.setOnClickListener { selectTier(TIER_30) }
        binding.tier100.setOnClickListener { selectTier(TIER_100) }
        binding.tier300.setOnClickListener { selectTier(TIER_300) }
        binding.channelWxpay.setOnClickListener { selectChannel(CHANNEL_WXPAY) }
        binding.channelAlipay.setOnClickListener { selectChannel(CHANNEL_ALIPAY) }
        binding.rechargeButton.setOnClickListener { recharge() }
        binding.orderStatusButton.setOnClickListener { queryOrder() }

        binding.updateStatus.text =
            getString(R.string.mine_version) + " " + FeedUpdater.installedVersion(requireContext())

        selectTier(amountFen)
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

    // ---- 数据渲染 ----

    private fun load() {
        viewLifecycleOwner.lifecycleScope.launch {
            val data = runCatching { repo.bootstrap().payload }.getOrNull() ?: return@launch
            payload = data
            val loggedIn = repo.isLoggedIn
            binding.avatarText.text = if (loggedIn) "我" else "游"
            binding.identityName.text =
                if (loggedIn) getString(R.string.mine_bind_phone) + "：已绑定" else getString(R.string.guest)
            val org = data.organizations.firstOrNull { it.id == data.currentOrgId }
            binding.identityStatus.text = when {
                !loggedIn -> getString(R.string.mine_account_guest_hint)
                org != null -> "${org.name} · ${org.role}"
                else -> getString(R.string.mine_no_org)
            }
            binding.logoutRow.isVisible = loggedIn

            // 额度口径：今日剩余 / 上限 / 已用，唯一事实源 billing quotas.free_msgs。
            binding.walletBalance.text = data.wallet.remainingMsgs.toString()
            binding.walletToday.text = data.wallet.limitMsgs.toString()
            binding.walletUsed.text = data.wallet.usedMsgs.toString()

            renderLocalContent()
        }
    }

    private fun renderLocalContent() {
        val data = payload
        val favCount = repo.favorites().size
        val recentCount = repo.recent().size
        binding.localValue.text = "收藏 $favCount · 最近 $recentCount"
    }

    // ---- 身份 ----

    private fun onAccountClicked() {
        if (!repo.isLoggedIn) {
            BindActivity.start(requireContext())
            return
        }
        AlertDialog.Builder(requireContext())
            .setTitle(R.string.mine_account_dialog_title)
            .setPositiveButton(R.string.mine_logout) { _, _ -> logout() }
            .setNegativeButton(R.string.mine_cancel, null)
            .show()
    }

    private fun confirmLogout() {
        AlertDialog.Builder(requireContext())
            .setTitle(R.string.mine_logout)
            .setMessage(R.string.mine_logout_confirm)
            .setNegativeButton(R.string.mine_cancel, null)
            .setPositiveButton(R.string.mine_dialog_confirm) { _, _ -> logout() }
            .show()
    }

    private fun logout() {
        repo.logout()
        showMessage(getString(R.string.mine_logout))
        requireActivity().recreate()
    }

    // ---- 快捷入口 ----

    private fun showFavorites() {
        val data = payload
        val names = repo.favorites().mapNotNull { id ->
            data?.capabilities?.firstOrNull { it.id == id }?.name ?: id
        }
        AlertDialog.Builder(requireContext())
            .setTitle(R.string.mine_quick_favorites)
            .setMessage(names.joinToString("、").ifBlank { getString(R.string.mine_favorites_empty) })
            .setPositiveButton(R.string.mine_dialog_close, null)
            .show()
    }

    private fun showRecent() {
        val names = repo.recent().map { it.name }
        AlertDialog.Builder(requireContext())
            .setTitle(R.string.mine_quick_recent)
            .setMessage(names.joinToString("、").ifBlank { getString(R.string.mine_recent_empty) })
            .setPositiveButton(R.string.mine_dialog_close, null)
            .show()
    }

    private fun showLocalContent() {
        AlertDialog.Builder(requireContext())
            .setTitle(R.string.mine_local_dialog_title)
            .setMessage(R.string.mine_local_clear_confirm)
            .setNegativeButton(R.string.mine_dialog_close, null)
            .setPositiveButton(R.string.mine_clear_local) { _, _ ->
                repo.clearLocalContent()
                renderLocalContent()
            }
            .show()
    }

    private fun refreshData() {
        viewLifecycleOwner.lifecycleScope.launch {
            val ok = runCatching { repo.bootstrap() }.isSuccess
            if (_binding == null) return@launch
            if (ok) {
                load()
                showMessage(getString(R.string.mine_refreshed))
            } else {
                showMessage(getString(R.string.update_failed, "bootstrap"))
            }
        }
    }

    // ---- 组织与邀请 ----

    private fun generateShareCode() {
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.generateShareCode()) {
                is MobileRepository.Outcome.Ok -> {
                    binding.shareCodeValue.text = r.value
                    copyText(r.value)
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    private fun joinOrganization() {
        val code = binding.joinCodeInput.text.toString().trim()
        if (code.length != 8) {
            showMessage(getString(R.string.mine_join_hint))
            return
        }
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.joinOrganization(code)) {
                is MobileRepository.Outcome.Ok -> {
                    binding.joinCodeInput.setText("")
                    showMessage(getString(R.string.mine_join_ok))
                    load()
                }
                is MobileRepository.Outcome.Err -> showMessage(r.message)
            }
        }
    }

    // ---- 钱包 ----

    private fun selectTier(fen: Int) {
        amountFen = fen
        binding.tier30.setBackgroundResource(
            if (fen == TIER_30) R.drawable.bg_chip_selected else R.drawable.bg_chip,
        )
        binding.tier100.setBackgroundResource(
            if (fen == TIER_100) R.drawable.bg_chip_selected else R.drawable.bg_chip,
        )
        binding.tier300.setBackgroundResource(
            if (fen == TIER_300) R.drawable.bg_chip_selected else R.drawable.bg_chip,
        )
    }

    private fun selectChannel(value: String) {
        channel = value
        binding.channelWxpay.strokeWidth = if (value == CHANNEL_WXPAY) 4 else 0
        binding.channelAlipay.strokeWidth = if (value == CHANNEL_ALIPAY) 4 else 0
    }

    private fun recharge() {
        viewLifecycleOwner.lifecycleScope.launch {
            when (val r = repo.recharge(amountFen, channel)) {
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

    // ---- 其它 ----

    private fun copyText(text: String) {
        if (text.isBlank()) return
        val manager = requireContext().getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        manager.setPrimaryClip(ClipData.newPlainText("CEOBuddy", text))
        showMessage(getString(R.string.mine_share_copy))
    }

    private fun showMessage(message: String) {
        Snackbar.make(binding.root, message, Snackbar.LENGTH_SHORT).show()
    }

    // ---- 统一热更 feed（契约见 mobile/hotupdate/README.md）----

    /** 手动「检查更新」：有则弹确认框，无则一句话说明，任何失败都不打扰第二次尝试。 */
    private fun checkUpdate() {
        binding.updateRow.isEnabled = false
        binding.updateStatus.text = getString(R.string.update_state_checking)
        viewLifecycleOwner.lifecycleScope.launch {
            val current = FeedUpdater.installedVersion(requireContext())
            val result = updater.check(current)
            if (_binding == null) return@launch
            binding.updateRow.isEnabled = true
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

        private const val TIER_30 = 3000
        private const val TIER_100 = 10000
        private const val TIER_300 = 30000
    }
}
