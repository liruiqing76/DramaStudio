import request from '@/utils/request'

export const videosAPI = {
  list(params) {
    return request.get('/videos', { params: params || {} })
  },
  /** 创建单条分镜视频生成任务，body: { drama_id, storyboard_id, prompt, image_url?, model?, ... } */
  create(body) {
    return request.post('/videos', body)
  },
  /** 将某集所有已完成分镜视频串接合成为一条成片（对齐 Agnes 插件「一键成片」） */
  episodeBatch(episodeId, body = {}) {
    return request.post(`/videos/episode/${episodeId}/batch`, body)
  }
}
