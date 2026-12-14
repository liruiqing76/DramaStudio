import request from '@/utils/request'

export const shopAPI = {
  // ---- 商品库 ----
  listGoods(params) {
    return request.get('/shop/goods', { params: params || {} })
  },
  hotTopics() {
    return request.get('/shop/hot-topics')
  },
  createGoods(data) {
    return request.post('/shop/goods', data)
  },
  updateGoods(id, data) {
    return request.put(`/shop/goods/${id}`, data)
  },
  deleteGoods(id) {
    return request.delete(`/shop/goods/${id}`)
  },
  // ---- 带货项目 ----
  listProjects(params) {
    return request.get('/shop/projects', { params: params || {} })
  },
  createProject(data) {
    return request.post('/shop/projects', data)
  },
  getProject(id) {
    return request.get(`/shop/projects/${id}`)
  },
  generateScript(id, body) {
    return request.post(`/shop/projects/${id}/script`, body || {})
  },
  saveScript(id, script) {
    return request.put(`/shop/projects/${id}/script`, { script })
  },
  bindStoryboard(id, storyboardId) {
    return request.put(`/shop/projects/${id}/storyboard`, { storyboard_id: storyboardId })
  },
  bindCharacter(id, characterId) {
    return request.put(`/shop/projects/${id}/character`, { character_id: characterId })
  },
  setVideo(id, videoPath) {
    return request.put(`/shop/projects/${id}/video`, { video_path: videoPath })
  },
  renderVideo(id, body) {
    return request.post(`/shop/projects/${id}/render`, body || {})
  },
  buildPublish(id) {
    return request.post(`/shop/projects/${id}/publish`)
  },
  // ---- 音色 / 视频编辑 ----
  listVoices() {
    return request.get('/shop/voices')
  },
  previewVoice(voice) {
    return request.get(`/shop/voices/${voice}/preview`)
  },
  editorAssets() {
    return request.get('/shop/editor/assets')
  },
  editorEdit(data) {
    return request.post('/shop/editor/edit', data)
  },
}
