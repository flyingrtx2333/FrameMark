<script setup>
import { useEscape } from '@/studio/session/useEscape.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { formatBillingAmount } from '@/utils/billingUnits.js'
import { formatSeconds } from '@/utils/labels.js'
import { inject } from 'vue'
import StorySelect from '@/components/StorySelect.vue'
import { vgenvDeoilAvailable } from '../../../desktop/vgenv-model.mjs'
import { draftsKey, sessionKey, pickersKey, shotsKey, confirmationKey, executionKey, catalogKey } from '@/studio/keys.js'

const { frameConfirmation, frameSettings, imageOptions, onImageModelChange, hasNamedCharacters,
  onFrameCharacterReferenceToggle, aiPromptProposalDialog, savingSegmentId, videoConfirmation,
  modelLabel, confirmationUpscale, confirmationTiers } = inject(draftsKey)
const { wb, jobRunning } = inject(sessionKey)
const { shotImages } = inject(pickersKey)
const { confirmFrameGeneration, acceptAiPromptProposal } = inject(shotsKey)
const { optimizingConfirmationPrompt, copiedConfirmationPrompt, selectVideoConfirmationStyle,
  optimizeConfirmationPrompt, copyConfirmationPrompt, requestConfirmVideoGeneration,
  optimizeBeforeGeneratePrompt, skipOptimizeAndConfirmVideoGeneration,
  optimizeAndConfirmVideoGeneration } = inject(confirmationKey)
const { videoInputSummary } = inject(executionKey)
const { videoStyleOptions } = inject(catalogKey)

useEscape(() => {
  if (frameConfirmation.value) frameConfirmation.value = null
  else if (videoConfirmation.value) videoConfirmation.value = null
  else return false
  return true
})
</script>

<template>
  <div v-if="frameConfirmation" class="cost-modal frame-generation-modal">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="frame-generation-title">
      <header><span>分镜 {{ wb.shotLabel(frameConfirmation.segment) }}</span><button type="button" aria-label="关闭生成帧弹窗" @click="frameConfirmation = null"><StoryCloseIcon /></button></header>
      <h2 id="frame-generation-title">{{ frameConfirmation.chain ? '重生成连续帧' : (shotImages(frameConfirmation.segment).length ? '生成另一张分镜图' : '生成分镜图') }}</h2>
      <div class="frame-generation-form">
        <label><span>图片模型</span><StorySelect v-model="frameSettings[frameConfirmation.segment.id].modelName" aria-label="选择图片模型" :options="imageOptions.models.map((model) => ({ value: model.model_name, label: model.display_name }))" @change="onImageModelChange(frameConfirmation.segment.id)" /></label>
        <label v-if="hasNamedCharacters(frameConfirmation.segment)" class="audio-switch frame-character-switch"><input :checked="frameSettings[frameConfirmation.segment.id].referenceMode === 'CONSISTENT'" type="checkbox" @change="onFrameCharacterReferenceToggle(frameConfirmation.segment.id, $event.target.checked)" /><span>采用角色参考图</span></label>
        <p v-if="frameConfirmation.chain" class="frame-chain-note">当前分镜生成成功后，将继续重生成同场景的后续连续帧。</p>
      </div>
      <footer class="cost-modal__actions"><button class="cost-modal__cancel" type="button" @click="frameConfirmation = null">取消</button><button class="cost-modal__confirm" type="button" @click="confirmFrameGeneration">确认生成</button></footer>
    </section>
  </div>

  <WorkbenchOverlay v-if="aiPromptProposalDialog" :title="`镜头 ${wb.shotLabel(aiPromptProposalDialog.segment)} · 候选提示词`"
    width="620px" :busy="Boolean(savingSegmentId)" @close="aiPromptProposalDialog = null">
    <textarea class="ai-prompt-proposal" aria-label="候选提示词" :value="aiPromptProposalDialog.prompt" readonly />
    <template #footer>
      <button type="button" :disabled="Boolean(savingSegmentId)" @click="aiPromptProposalDialog = null">关闭</button>
      <button class="primary" type="button" :disabled="Boolean(savingSegmentId) || jobRunning" @click="acceptAiPromptProposal">应用到分镜</button>
    </template>
  </WorkbenchOverlay>

  <div v-if="videoConfirmation" class="cost-modal video-confirmation-modal" :class="{ 'h3-video-confirmation': videoConfirmation.finalPrompt }">
    <div class="cost-modal__backdrop" aria-hidden="true"></div>
    <section role="dialog" aria-modal="true" aria-labelledby="video-confirmation-title">
      <header class="video-confirmation-header">
        <div>
          <span>分镜 {{ wb.shotLabel(videoConfirmation.segment) }}</span>
          <h2 id="video-confirmation-title">确认生成视频</h2>
        </div>
        <button type="button" aria-label="关闭视频生成确认弹窗" :disabled="optimizingConfirmationPrompt" @click="videoConfirmation = null; copiedConfirmationPrompt = false"><StoryCloseIcon /></button>
      </header>
      <div class="video-confirmation-body">
        <dl>
          <div><dt>模型</dt><dd>{{ modelLabel(videoConfirmation.settings.modelName) }}</dd></div>
          <div><dt>规格</dt><dd>{{ videoConfirmation.settings.resolution.toUpperCase() }}<template v-if="confirmationUpscale">（{{ confirmationUpscale.toUpperCase() }} ×2 超分）</template> · {{ formatSeconds(videoConfirmation.settings.durationSeconds) }} 秒</dd></div>
          <div v-if="videoConfirmation.estimate?.model_tier && videoConfirmation.settings.combatEnhancement">
            <dt>武打增强</dt><dd>动作速度 {{ videoConfirmation.settings.motionSpeed }}</dd>
          </div>
          <div v-if="videoConfirmation.estimate?.model_tier">
            <dt>模型档位</dt>
            <dd>
              <StorySelect v-model="videoConfirmation.vgenvTier" class="video-confirmation-tier"
                aria-label="模型档位" placeholder="选择档位" :menu-min-width="112" :options="confirmationTiers" />
            </dd>
          </div>
          <div v-if="vgenvDeoilAvailable(videoConfirmation.vgenvTier, videoConfirmation.settings.resolution, videoConfirmation.settings.combatEnhancement)">
            <dt>去油优化</dt><dd><input v-model="videoConfirmation.settings.deoil" type="checkbox" aria-label="本次去油优化" /></dd>
          </div>
          <div><dt>生成方式</dt><dd>{{ videoConfirmation.textOnly ? '文生视频' : (videoConfirmation.strictFirstFrame ? (videoConfirmation.settings.lastFrameUrl ? '首尾帧生成' : '首帧生成') : (videoConfirmation.usesPreviousTail ? videoInputSummary(videoConfirmation.segment) : '参考素材生成')) }}</dd></div>
          <div>
            <dt>画面风格</dt>
            <dd>
              <StorySelect :model-value="videoConfirmation.styleVersionId" class="video-confirmation-style" aria-label="本次画面风格"
                :options="videoStyleOptions" :menu-min-width="220" :disabled="videoConfirmation.refreshingStyle || optimizingConfirmationPrompt"
                @change="selectVideoConfirmationStyle" />
            </dd>
          </div>
          <div v-if="videoConfirmation.sceneReference"><dt>场景参考</dt><dd>{{ videoConfirmation.sceneReference.name }}</dd></div>
          <div v-if="!videoConfirmation.finalPrompt && videoConfirmation.usesShotImage"><dt>分镜图</dt><dd>参与生成</dd></div>
          <div v-if="videoConfirmation.customReference"><dt>自定义参考</dt><dd>已启用</dd></div>
          <div v-if="videoConfirmation.videoReference"><dt>视频参考</dt><dd>{{ videoConfirmation.videoReference.label }} · {{ videoConfirmation.videoReference.durationSeconds.toFixed(1) }} 秒</dd></div>
          <div v-if="videoConfirmation.assetCount"><dt>角色素材</dt><dd>{{ videoConfirmation.assetCount }} 个</dd></div>
          <div v-if="videoConfirmation.skippedCharacterNames?.length"><dt>未引用角色图</dt><dd>{{ videoConfirmation.skippedCharacterNames.join('、') }}</dd></div>
          <template v-if="!['BYOK', 'LOCAL_COMPSHARE', 'LOCAL_H3'].includes(videoConfirmation.estimate?.billing_mode)">
            <div><dt>预冻结</dt><dd>{{ formatBillingAmount(videoConfirmation.estimate, 'reserve_amount', 'reserve_amount_credits') }}</dd></div>
            <div><dt>可用余额</dt><dd>{{ formatBillingAmount(videoConfirmation.estimate, 'available_cny') }}</dd></div>
          </template>
          <div v-else><dt>计费方式</dt><dd>{{ videoConfirmation.estimate?.billing_mode === 'LOCAL_H3' ? '本地机器' : (videoConfirmation.directCompshare ? '优云智算' : '自有 API') }}</dd></div>
        </dl>
        <p v-if="videoConfirmation.directCompshare">任务将由当前浏览器直连优云智算，平台不记录成本或余额消耗。</p>
        <p v-else-if="videoConfirmation.estimate?.allowed_tiers && !videoConfirmation.vgenvTier" class="error">首尾帧生成 {{ videoConfirmation.settings.resolution.toUpperCase() }} 请选择{{ confirmationTiers.map(tier => tier.label).join('、') }}档，或改用 768P。</p>
        <p v-else-if="videoConfirmation.estimate?.billing_mode === 'BYOK'">{{ videoConfirmation.estimate.sufficient ? '费用由你配置的接口服务商结算。' : '请在「AI 接口」保存' + (videoConfirmation.estimate.provider_name || '视频') + '密钥。' }}</p>
        <p v-else-if="videoConfirmation.estimate?.billing_mode !== 'LOCAL_H3'" :class="{ error: !videoConfirmation.estimate?.sufficient }">{{ videoConfirmation.estimate?.sufficient ? '提交后先冻结预计上限，成功按实际用量结算，失败自动退回。' : '余额不足，请联系管理员充值后再生成。' }}</p>
        <div v-if="videoConfirmation.finalPrompt" class="h3-prompt-preview" :aria-busy="videoConfirmation.refreshingStyle">
          <fieldset v-if="videoConfirmation.finalPrompt.references.length" class="h3-prompt-references">
            <legend>参考素材顺序</legend>
            <ol>
              <li v-for="item in videoConfirmation.finalPrompt.references" :key="item.label">
                <img v-if="item.kind === 'image'" :src="item.url" alt="" />
                <span><b>{{ item.label }}</b> {{ item.name }} · {{ item.purpose }}</span>
              </li>
            </ol>
          </fieldset>
          <div class="h3-prompt-text">
            <div class="h3-prompt-heading">
              <label for="video-confirmation-prompt">{{ ['compshare', 'vgenv'].includes(videoConfirmation.model.provider_key) ? '提交提示词' : '最终提示词' }} <small v-if="videoConfirmation.finalPrompt.optimized">已优化</small><small v-else-if="videoConfirmation.finalPrompt.outdated">待重新优化</small></label>
              <div class="h3-prompt-heading-actions">
                <small v-if="videoConfirmation.model.provider_key === 'compshare'">优云 Context-IR 已开启</small>
                <small v-else-if="videoConfirmation.model.provider_key === 'vgenv'">由 vgenv 在提交后优化</small>
                <button
                  v-if="videoConfirmation.model.provider_key === 'local-h3'"
                  class="h3-prompt-action h3-prompt-optimize"
                  type="button"
                  :disabled="optimizingConfirmationPrompt || videoConfirmation.refreshingStyle"
                  @click="optimizeConfirmationPrompt"
                ><WorkbenchIcon name="sparkles" /><span>{{ optimizingConfirmationPrompt ? '正在优化…' : (videoConfirmation.finalPrompt.optimized ? '重新生成' : '优化提示词') }}</span></button>
                <button
                  v-if="videoConfirmation.finalPrompt.prompt"
                  class="h3-prompt-action"
                  type="button"
                  :disabled="optimizingConfirmationPrompt || videoConfirmation.refreshingStyle"
                  @click="copyConfirmationPrompt"
                ><WorkbenchIcon name="copy" /><span>{{ copiedConfirmationPrompt ? '已复制' : '复制' }}</span></button>
              </div>
            </div>
            <textarea id="video-confirmation-prompt" :value="videoConfirmation.finalPrompt.prompt" spellcheck="false" readonly />
          </div>
        </div>
      </div>
      <footer class="video-confirmation-footer">
        <p v-if="videoConfirmation.finalPrompt?.error" class="error" role="alert">{{ videoConfirmation.finalPrompt.error }}</p>
        <div class="cost-modal__actions">
          <button class="cost-modal__cancel" type="button" :disabled="optimizingConfirmationPrompt" @click="videoConfirmation = null; copiedConfirmationPrompt = false">取消</button>
          <button class="cost-modal__confirm" type="button" :disabled="!videoConfirmation.estimate?.sufficient || (videoConfirmation.estimate.allowed_tiers && !videoConfirmation.vgenvTier) || optimizingConfirmationPrompt || videoConfirmation.refreshingStyle" @click="requestConfirmVideoGeneration">{{ optimizingConfirmationPrompt ? '正在优化…' : videoConfirmation.refreshingStyle ? '正在更新…' : '确认并生成' }}</button>
        </div>
      </footer>
    </section>
  </div>

  <WorkbenchOverlay v-if="optimizeBeforeGeneratePrompt && videoConfirmation" title="是否先优化提示词？" kind="optimize-confirm" width="460px" @close="optimizeBeforeGeneratePrompt = false">
    <p>当前为本机 MiniMax H3 且提示词尚未优化，是否自动优化提示词后立即生成视频？</p>
    <template #footer>
      <button type="button" @click="skipOptimizeAndConfirmVideoGeneration">直接生成</button>
      <button type="button" @click="optimizeBeforeGeneratePrompt = false">取消</button>
      <button class="primary" type="button" @click="optimizeAndConfirmVideoGeneration">自动优化并生成</button>
    </template>
  </WorkbenchOverlay>
</template>
