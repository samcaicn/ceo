package com.ceobuddy.app.ui.chat

import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.ceobuddy.app.App
import com.ceobuddy.app.R
import com.ceobuddy.app.data.Capability
import com.ceobuddy.app.data.SessionStore
import com.ceobuddy.app.databinding.FragmentChatBinding
import com.google.android.material.chip.Chip
import kotlinx.coroutines.launch

/**
 * 对话页：能力胶囊选择语境，本地线程留档。
 * 云端会话端点接入后，只需把 send/加载换成仓库调用，UI 不变。
 */
class ChatFragment : Fragment() {

    private var _binding: FragmentChatBinding? = null
    private val binding get() = requireNotNull(_binding)

    private val repo by lazy { App.get().repository }
    private lateinit var adapter: MessageAdapter

    private var capabilities: List<Capability> = emptyList()
    private var threads: MutableMap<String, MutableList<SessionStore.LocalMessage>> = mutableMapOf()
    private var currentKey: String = KEY_DEFAULT
    private var nextId: Long = 1L

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        _binding = FragmentChatBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        adapter = MessageAdapter()
        binding.messages.layoutManager = LinearLayoutManager(requireContext()).apply { stackFromEnd = true }
        binding.messages.adapter = adapter

        binding.send.setOnClickListener { sendCurrentInput() }
        binding.input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable?) = Unit
        })

        loadCapabilities()
    }

    private fun loadCapabilities() {
        viewLifecycleOwner.lifecycleScope.launch {
            val payload = runCatching { repo.bootstrap().payload }.getOrNull() ?: return@launch
            capabilities = payload.capabilities
            threads = repo.threads()
            buildCapsules(arguments?.getString(ARG_CAPABILITY_ID))
        }
    }

    private fun buildCapsules(preselectId: String?) {
        val group = binding.capsules
        group.removeAllViews()
        val entries = listOf(KEY_DEFAULT to "默认") +
            capabilities.map { it.id to it.name }
        entries.forEach { (id, label) ->
            val chip = Chip(requireContext()).apply {
                text = label
                tag = id
                isCheckable = true
                isChecked = id == (preselectId ?: KEY_DEFAULT)
                setChipBackgroundColorResource(R.color.chip_bg)
                setTextColor(requireContext().getColor(R.color.text_secondary))
            }
            group.addView(chip)
            if (chip.isChecked) selectThread(id)
        }
        if (group.checkedChipId == View.NO_ID) {
            (group.getChildAt(0) as? Chip)?.isChecked = true
        }
        group.setOnCheckedStateChangeListener { _, checkedIds ->
            val id = checkedIds.firstOrNull() ?: return@setOnCheckedStateChangeListener
            val chip = group.findViewById<Chip>(id) ?: return@setOnCheckedStateChangeListener
            selectThread(chip.tag as? String ?: KEY_DEFAULT)
        }
        updateSuggestion()
    }

    private fun selectThread(key: String) {
        currentKey = key
        adapter.submit(threads[key] ?: mutableListOf())
        updateSuggestion()
    }

    private fun updateSuggestion() {
        val cap = capabilities.firstOrNull { it.id == currentKey }
        val question = cap?.mediaJson?.demoScript?.question
        binding.suggestion.isVisible = !question.isNullOrBlank()
        binding.suggestion.text = question?.let { getString(R.string.chat_try) + "：" + it }.orEmpty()
        binding.suggestion.setOnClickListener {
            binding.input.setText(question)
            binding.input.setSelection(binding.input.text.length)
        }
    }

    private fun sendCurrentInput() {
        val text = binding.input.text.toString().trim()
        if (text.isEmpty()) return
        val list = threads.getOrPut(currentKey) { mutableListOf() }
        list.add(SessionStore.LocalMessage(nextId++, SessionStore.Role.USER, text))
        while (list.size > 100) list.removeAt(0)
        repo.saveThread(currentKey, list)
        adapter.submit(list)
        binding.input.setText("")
        binding.messages.scrollToPosition(adapter.itemCount - 1)
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        private const val ARG_CAPABILITY_ID = "capability_id"
        private const val KEY_DEFAULT = "default"

        fun newInstance(capabilityId: String?): ChatFragment = ChatFragment().apply {
            arguments = Bundle().apply { putString(ARG_CAPABILITY_ID, capabilityId) }
        }
    }
}
