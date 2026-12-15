import request from '@/utils/request'

export const novelAPI = {
  write(data) {
    return request.post('/novels/write', data || {})
  },
  adapt(data) {
    return request.post('/novels/adapt', data || {})
  },
}
