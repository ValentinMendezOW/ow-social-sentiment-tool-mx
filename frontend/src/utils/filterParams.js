/**
 * Convert the global filters object from AppLayout into API query params.
 * @param {{ keyword?: string, source?: string, dateRange?: [dayjs, dayjs] | null }} filters
 * @returns {{ keyword?: string, source?: string, date_from?: string, date_to?: string }}
 */
export function filtersToParams(filters = {}) {
  const params = {}
  if (filters.keyword) params.keyword = filters.keyword
  if (filters.source) params.source = filters.source
  if (filters.dateRange?.length === 2) {
    params.date_from = filters.dateRange[0].format('YYYY-MM-DD')
    params.date_to = filters.dateRange[1].format('YYYY-MM-DD')
  }
  return params
}
