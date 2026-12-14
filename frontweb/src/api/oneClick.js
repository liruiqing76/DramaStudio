import request from '@/utils/request'

/**
 * 一句话成片：后端 `/one-click/pipelines` 一键流水线。
 * 一条一句话梗概 → 剧本 → 角色/场景/道具 → 分镜 → 首帧图 → 分镜视频 → 合成 mp4。
 */
export const oneClickAPI = {
  /** 启动一键流水线，body: { premise, episode_count?, storyboard_count?, shot_duration?, genre?, style?, aspect_ratio? } */
  start(body) {
    return request.post('/one-click/pipelines', body)
  },
  /** 查询流水线状态与步骤进度 */
  get(id) {
    return request.get(`/one-click/pipelines/${id}`)
  },
  /** 历史流水线列表 */
  list(params) {
    return request.get('/one-click/pipelines', { params: params || {} })
  },
  /** 取消运行中的流水线 */
  cancel(id) {
    return request.post(`/one-click/pipelines/${id}/cancel`)
  }
}
