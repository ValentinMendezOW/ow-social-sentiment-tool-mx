import { useState } from 'react'
import { Button, Tooltip, message } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import api, { isStaticApiMode } from '../api/client'

/**
 * Reusable HTML export button. Calls /api/export/{page} which writes an HTML file to disk
 * and returns {path, filename, size_kb}.
 *
 * @param {string} page - Export page name (overview, sentiment, heatmap, comention, dimensions, entities, trends, insights, posts, comparison)
 * @param {object} params - Query params (run_id, project_id, etc.)
 * @param {string} [label] - Button label (defaults to "Export HTML")
 * @param {string} [size] - Ant Design button size
 */
export default function ExportHtmlButton({ page, params, label = 'Export HTML', size = 'small', ...rest }) {
  const [loading, setLoading] = useState(false)
  if (isStaticApiMode()) return null

  const handleClick = async () => {
    setLoading(true)
    try {
      const qs = {}
      Object.entries(params || {}).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') qs[k] = v
      })
      const { data } = await api.get(`/export/${page}`, { params: qs, timeout: 120000 })
      message.success(
        <span>
          Exported <b>{data.filename}</b> ({data.size_kb} KB)<br/>
          <code style={{ fontSize: 11, userSelect: 'all' }}>{data.path}</code>
        </span>,
        8,
      )
    } catch (e) {
      message.error(e.response?.data?.detail || 'Export failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Tooltip title="Generate self-contained HTML report to data/exports/">
      <Button icon={<DownloadOutlined />} size={size} onClick={handleClick} loading={loading} {...rest}>
        {label}
      </Button>
    </Tooltip>
  )
}
