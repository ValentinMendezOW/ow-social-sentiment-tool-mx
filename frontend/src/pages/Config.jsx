import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Card, Form, Input, InputNumber, Button, List, Tag, Space, message,
  Select, Table, Badge, Divider, Checkbox, Tabs, Typography, Tooltip,
  Popconfirm, Switch, Alert, Progress, Steps, Collapse, Drawer, Dropdown, Modal, Spin
} from 'antd'
import {
  PlusOutlined, PlayCircleOutlined, ReloadOutlined, ThunderboltOutlined,
  RocketOutlined, DeleteOutlined, CheckOutlined, CloseOutlined,
  EyeOutlined, SearchOutlined, MinusCircleOutlined, EditOutlined,
  DownloadOutlined, UploadOutlined, BranchesOutlined, InfoCircleOutlined,
  PauseCircleOutlined, MoreOutlined, ExportOutlined, ClearOutlined,
  ToolOutlined, LinkOutlined
} from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import { findPreferredDefaultRun, sortCompletedRuns } from '../utils/runs'
import useAvailableModels from '../utils/useAvailableModels'

const { Text, Paragraph } = Typography
const { Panel } = Collapse

const STATUS_COLORS = {
  pending: 'default', discovering: 'processing', discovered: 'cyan',
  fetching: 'processing', fetched: 'blue',
  filtering: 'processing', filtered: 'geekblue',
  scraping: 'processing', scraped: 'purple',
  combining: 'processing',
  running: 'processing', done: 'success', failed: 'error',
}
const STATUS_LABELS = {
  fetching: 'fetching', fetched: 'fetched',
  scraped: 'scraped', combining: 'combining',
}

const PHASE_STEPS = ['discover', 'fetch', 'filter', 'scrape', 'combine']
const PHASE_TO_BACKEND = { discover: 'discover', fetch: 'fetch', filter: 'filter', scrape: 'scrape', combine: 'combine' }
const BACKEND_PHASE_TO_UI = { discover: 'discover', fetch: 'fetch', filter: 'filter', scrape: 'scrape', combine: 'combine', done: 'combine' }

function phaseIndex(phase) {
  const uiPhase = BACKEND_PHASE_TO_UI[phase] || phase
  const idx = PHASE_STEPS.indexOf(uiPhase)
  return idx >= 0 ? idx : 0
}

// =====================================================
// Projects Tab
// =====================================================
function ProjectsTab({ projects, loadProjects, selectedProject, setSelectedProject }) {
  const [form] = Form.useForm()
  const [editForm] = Form.useForm()
  const [editOpen, setEditOpen] = useState(false)
  const [editProject, setEditProject] = useState(null)
  const [editTargetAliases, setEditTargetAliases] = useState([''])
  const [editCompetitors, setEditCompetitors] = useState([{ name: '', aliases: [''] }])

  const handleCreate = async (values) => {
    try {
      await api.post('/projects', {
        name: values.name,
        description: values.description || '',
      })
      message.success('Project created')
      form.resetFields()
      loadProjects()
    } catch {
      message.error('Failed to create project')
    }
  }

  const openEdit = (project) => {
    setEditProject(project)
    editForm.setFieldsValue({
      name: project.name,
      target_company: project.target_company || '',
      aspect_categories: project.aspect_categories?.join(', ') || '',
      description: project.description || '',
      analysis_guidance: project.analysis_guidance || '',
    })
    setEditTargetAliases(project.target_aliases?.length ? [...project.target_aliases] : [''])
    const comps = project.competitors?.map(name => ({
      name,
      aliases: project.competitor_aliases?.[name]?.length ? [...project.competitor_aliases[name]] : [''],
    })) || [{ name: '', aliases: [''] }]
    setEditCompetitors(comps.length > 0 ? comps : [{ name: '', aliases: [''] }])
    setEditOpen(true)
  }

  const handleEditSave = async (values) => {
    if (!editProject) return
    try {
      const compNames = editCompetitors.map(c => c.name.trim()).filter(Boolean)
      const compAliases = {}
      editCompetitors.forEach(c => {
        const name = c.name.trim()
        const aliases = c.aliases.map(a => a.trim()).filter(Boolean)
        if (name && aliases.length > 0) compAliases[name] = aliases
      })
      const tAliases = editTargetAliases.map(a => a.trim()).filter(Boolean)
      const aspects = values.aspect_categories ? values.aspect_categories.split(',').map(s => s.trim()).filter(Boolean) : []
      await api.put(`/projects/${editProject.id}`, {
        name: values.name,
        description: values.description || '',
        target_company: values.target_company || '',
        target_aliases: tAliases,
        competitors: compNames,
        competitor_aliases: compAliases,
        aspect_categories: aspects,
        analysis_guidance: values.analysis_guidance || '',
      })
      message.success('Project updated')
      setEditOpen(false)
      loadProjects()
    } catch {
      message.error('Failed to update project')
    }
  }

  const handleDelete = async (projectId) => {
    try {
      await api.delete(`/projects/${projectId}`)
      message.success('Project deleted')
      if (selectedProject === projectId) setSelectedProject(null)
      loadProjects()
    } catch {
      message.error('Failed to delete project')
    }
  }

  return (
    <div>
      <Card title="Create New Project" size="small" style={{ marginBottom: 16 }}>
        <Form form={form} layout="vertical" onFinish={handleCreate}>
          <div style={{ display: 'flex', gap: 16, alignItems: 'flex-end' }}>
            <Form.Item name="name" label="Name" rules={[{ required: true }]} style={{ flex: 1, marginBottom: 0 }}>
              <Input placeholder="e.g. Acme Analysis" />
            </Form.Item>
            <Form.Item name="description" label="Description" style={{ flex: 2, marginBottom: 0 }}>
              <Input placeholder="Optional project description" />
            </Form.Item>
            <Form.Item style={{ marginBottom: 0 }}>
              <Button type="primary" htmlType="submit" icon={<PlusOutlined />}>Create Project</Button>
            </Form.Item>
          </div>
        </Form>
      </Card>

      <Card title="Existing Projects" size="small">
        <List
          dataSource={projects} size="small"
          renderItem={project => (
            <List.Item
              actions={[
                <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(project)}>Edit</Button>,
                <Button size="small" type={project.id === selectedProject ? 'primary' : 'default'}
                  onClick={() => setSelectedProject(project.id)}>
                  {project.id === selectedProject ? 'Active' : 'Select'}
                </Button>,
                <Popconfirm title="Delete this project and all its data?" onConfirm={() => handleDelete(project.id)}
                  okText="Delete" okButtonProps={{ danger: true }}>
                  <Button size="small" danger icon={<DeleteOutlined />} />
                </Popconfirm>,
              ]}
            >
              <List.Item.Meta
                title={<span>{project.name} {project.id === selectedProject && <Tag color="gold">Active</Tag>}</span>}
                description={
                  <Space size={4} wrap direction="vertical" style={{ width: '100%' }}>
                    {project.description && <Text type="secondary" style={{ fontSize: 12 }}>{project.description}</Text>}
                    <Space size={4} wrap>
                      {project.target_company && (
                        <Tooltip title={project.target_aliases?.length ? `Aliases: ${project.target_aliases.join(', ')}` : ''}>
                          <Tag color="green">{project.target_company}{project.target_aliases?.length > 0 && ` (+${project.target_aliases.length})`}</Tag>
                        </Tooltip>
                      )}
                      {project.competitors?.map(c => {
                        const aliases = project.competitor_aliases?.[c] || []
                        return (
                          <Tooltip key={c} title={aliases.length ? `Aliases: ${aliases.join(', ')}` : ''}>
                            <Tag color="blue">{c}{aliases.length > 0 && ` (+${aliases.length})`}</Tag>
                          </Tooltip>
                        )
                      })}
                      {project.aspect_categories?.map(a => <Tag key={a} color="orange">{a}</Tag>)}
                    </Space>
                  </Space>
                }
              />
            </List.Item>
          )}
          locale={{ emptyText: 'No projects yet.' }}
        />
      </Card>

      {/* Edit Project Drawer */}
      <Drawer
        title={`Edit Project: ${editProject?.name || ''}`}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        width={600}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="primary" onClick={() => editForm.submit()}>Save Changes</Button>
          </div>
        }
      >
        <Form form={editForm} layout="vertical" onFinish={handleEditSave}>
          <Form.Item name="name" label="Name" rules={[{ required: true }]}>
            <Input />
          </Form.Item>

          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Target Company</Text>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <Form.Item name="target_company" noStyle>
                <Input placeholder="Company name" style={{ width: 200 }} />
              </Form.Item>
              <div style={{ flex: 1, minWidth: 200 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>Aliases:</Text>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                  {editTargetAliases.map((alias, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <Input
                        size="small" placeholder="alias" value={alias}
                        onChange={e => { const c = [...editTargetAliases]; c[idx] = e.target.value; setEditTargetAliases(c) }}
                        style={{ width: 140 }}
                      />
                      {editTargetAliases.length > 1 && (
                        <Button icon={<MinusCircleOutlined />} size="small" type="text" danger
                          onClick={() => setEditTargetAliases(editTargetAliases.filter((_, i) => i !== idx))} />
                      )}
                    </div>
                  ))}
                  <Button type="dashed" size="small" icon={<PlusOutlined />}
                    onClick={() => setEditTargetAliases([...editTargetAliases, ''])}>Alias</Button>
                </div>
              </div>
            </div>
          </div>

          <div style={{ marginBottom: 16 }}>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Competitors</Text>
            {editCompetitors.map((comp, cIdx) => (
              <div key={cIdx}
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap',
                         marginBottom: 8, padding: '6px 10px', background: '#fafafa', borderRadius: 6 }}
              >
                <Input
                  placeholder="Competitor name" value={comp.name}
                  onChange={e => { const c = [...editCompetitors]; c[cIdx] = { ...c[cIdx], name: e.target.value }; setEditCompetitors(c) }}
                  style={{ width: 200 }}
                />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>Aliases:</Text>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
                    {comp.aliases.map((alias, aIdx) => (
                      <div key={aIdx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <Input
                          size="small" placeholder="alias" value={alias}
                          onChange={e => {
                            const c = [...editCompetitors]; const a = [...c[cIdx].aliases]; a[aIdx] = e.target.value
                            c[cIdx] = { ...c[cIdx], aliases: a }; setEditCompetitors(c)
                          }}
                          style={{ width: 140 }}
                        />
                        {comp.aliases.length > 1 && (
                          <Button icon={<MinusCircleOutlined />} size="small" type="text" danger
                            onClick={() => {
                              const c = [...editCompetitors]; c[cIdx] = { ...c[cIdx], aliases: c[cIdx].aliases.filter((_, i) => i !== aIdx) }
                              setEditCompetitors(c)
                            }} />
                        )}
                      </div>
                    ))}
                    <Button type="dashed" size="small" icon={<PlusOutlined />}
                      onClick={() => { const c = [...editCompetitors]; c[cIdx] = { ...c[cIdx], aliases: [...c[cIdx].aliases, ''] }; setEditCompetitors(c) }}>
                      Alias
                    </Button>
                  </div>
                </div>
                {editCompetitors.length > 1 && (
                  <Button icon={<DeleteOutlined />} size="small" type="text" danger style={{ marginTop: 4 }}
                    onClick={() => setEditCompetitors(editCompetitors.filter((_, i) => i !== cIdx))} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />}
              onClick={() => setEditCompetitors([...editCompetitors, { name: '', aliases: [''] }])}>
              Add Competitor
            </Button>
          </div>

          <Form.Item name="aspect_categories" label="Aspects of Interest (metadata, comma-separated)">
            <Input placeholder="For reference only — filters set per job" />
          </Form.Item>
          <Form.Item name="analysis_guidance" label="Analysis Guidance" tooltip="Custom instructions for LLM analysis of this project's posts">
            <Input.TextArea rows={3} placeholder="e.g. Focus on customer service complaints. Flag mentions of pricing changes." />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Drawer>
    </div>
  )
}

// =====================================================
// Data Sources Tab (multi-subreddit / multi-query)
// =====================================================
function DataSourcesTab({ selectedProject, loadJobs }) {
  const [nickname, setNickname] = useState('')
  const [defaultEntity, setDefaultEntity] = useState('')
  const [defaultGeography, setDefaultGeography] = useState('')
  const [subreddits, setSubreddits] = useState([''])
  const [searchQueries, setSearchQueries] = useState([''])
  const [sort, setSort] = useState('new')
  const [timeFilter, setTimeFilter] = useState('all')
  const [searchSort, setSearchSort] = useState('relevance')
  const [searchTimeFilter, setSearchTimeFilter] = useState('year')
  const [maxWorkers, setMaxWorkers] = useState(4)
  const [rateLimit, setRateLimit] = useState(1.5)
  const [cartesianMode, setCartesianMode] = useState(false)
  const [maxPostsPerSearch, setMaxPostsPerSearch] = useState(0)
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [bulkSubreddits, setBulkSubreddits] = useState(false)
  const [bulkQueries, setBulkQueries] = useState(true)
  const [bulkSubText, setBulkSubText] = useState('')
  const [bulkQueryText, setBulkQueryText] = useState('')
  const [loading, setLoading] = useState(false)
  const fileInputRef = useRef(null)

  const applyConfig = (cfg) => {
    setNickname(cfg?.nickname || '')
    setDefaultEntity(cfg?.default_entity || '')
    setDefaultGeography(cfg?.default_geography || '')
    setSubreddits(cfg?.subreddits?.length ? cfg.subreddits : [''])
    setSearchQueries(cfg?.search_queries?.length ? cfg.search_queries : [''])
    setSort(cfg?.sort || 'new')
    setTimeFilter(cfg?.time_filter || 'all')
    setSearchSort(cfg?.search_sort || 'relevance')
    setSearchTimeFilter(cfg?.search_time_filter || 'year')
    setMaxWorkers(cfg?.max_workers ?? 4)
    setRateLimit(cfg?.rate_limit ?? 1.5)
    setCartesianMode(cfg?.cartesian_mode ?? false)
    setMaxPostsPerSearch(cfg?.max_posts_per_search ?? 0)
    setDateFrom(cfg?.date_from || '')
    setDateTo(cfg?.date_to || '')
  }

  const addSubreddit = () => setSubreddits([...subreddits, ''])
  const removeSubreddit = (idx) => setSubreddits(subreddits.filter((_, i) => i !== idx))
  const updateSubreddit = (idx, val) => { const copy = [...subreddits]; copy[idx] = val; setSubreddits(copy) }

  const addSearchQuery = () => setSearchQueries([...searchQueries, ''])
  const removeSearchQuery = (idx) => setSearchQueries(searchQueries.filter((_, i) => i !== idx))
  const updateSearchQuery = (idx, val) => { const copy = [...searchQueries]; copy[idx] = val; setSearchQueries(copy) }

  const buildConfig = () => {
    // If bulk mode is active, parse text fields first (user may not have blurred)
    const subs = bulkSubreddits
      ? bulkSubText.split(';').map(s => s.trim()).filter(Boolean)
      : subreddits.map(s => s.trim()).filter(Boolean)
    const queries = bulkQueries
      ? bulkQueryText.split(';').map(s => s.trim()).filter(Boolean)
      : searchQueries.map(s => s.trim()).filter(Boolean)
    return {
      subreddits: subs,
      search_queries: queries,
      sort,
      time_filter: timeFilter,
      search_sort: searchSort,
      search_time_filter: searchTimeFilter,
      max_workers: maxWorkers,
      rate_limit: rateLimit,
      cartesian_mode: cartesianMode,
      max_posts_per_search: maxPostsPerSearch,
      date_from: dateFrom,
      date_to: dateTo,
    }
  }

  const handleExport = () => {
    const cfg = buildConfig()
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `scrape-config-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    message.success('Config exported')
  }

  const handleImport = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (evt) => {
      try {
        const cfg = JSON.parse(evt.target.result)
        applyConfig(cfg)
        message.success('Config imported')
      } catch {
        message.error('Invalid JSON file')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleCreateJob = async () => {
    if (!selectedProject) { message.warning('Select a project first in the Projects tab'); return }
    const cfg = buildConfig()
    if (cfg.subreddits.length === 0 && cfg.search_queries.length === 0) {
      message.warning('Add at least one subreddit or search query')
      return
    }
    setLoading(true)
    try {
      await api.post('/jobs', {
        project_id: selectedProject,
        source_type: 'reddit',
        source_subtype: cfg.subreddits.length > 0 ? 'subreddit' : 'search',
        nickname,
        default_entity: defaultEntity,
        default_geography: defaultGeography,
        config: cfg,
      })
      message.success('Scrape job created — discovery starting...')
      setTimeout(loadJobs, 1000)
    } catch {
      message.error('Failed to create job')
    }
    setLoading(false)
  }

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      <Card size="small" style={{ marginBottom: 16 }}>
        <div style={{ marginBottom: 12 }}>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>Dataset Nickname</Text>
          <Input
            placeholder="e.g. WF Reddit Q1 2026, Mobile Banking Sentiment"
            value={nickname}
            onChange={e => setNickname(e.target.value)}
            style={{ maxWidth: 500 }}
          />
          <div style={{ marginTop: 2 }}>
            <Text type="secondary" style={{ fontSize: 11 }}>Give this dataset a friendly name so you can identify it easily.</Text>
          </div>
        </div>
      </Card>

      <Collapse size="small" style={{ marginBottom: 16 }} items={[{
        key: 'targets',
        label: <Text type="secondary" style={{ fontSize: 12 }}>Default Targets (Entity, Geography)</Text>,
        children: (
          <div>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
              Optionally set default entity and geography for this dataset.
              These can be overridden later in Analysis or Meta-Analysis.
            </Paragraph>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Entity</Text>
                <Input
                  placeholder="e.g. Wells Fargo, Chase, Banamex"
                  value={defaultEntity}
                  onChange={e => setDefaultEntity(e.target.value)}
                />
              </div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Geography</Text>
                <Input
                  placeholder="e.g. US, Mexico, UK, Global"
                  value={defaultGeography}
                  onChange={e => setDefaultGeography(e.target.value)}
                />
              </div>
            </div>
          </div>
        ),
      }]} />

      <Card title="Reddit Subreddits" size="small" style={{ marginBottom: 16 }}
        extra={<Switch size="small" checked={bulkSubreddits} onChange={v => {
          if (v) {
            setBulkSubText(subreddits.filter(Boolean).join('; '))
            setBulkSubreddits(true)
          } else {
            // parse textarea back to array
            setBulkSubreddits(false)
          }
        }} checkedChildren="Bulk" unCheckedChildren="List" />}
      >
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Specify one or more subreddits to discover threads from. The scraper will pull listing pages from each.
        </Paragraph>
        {bulkSubreddits ? (
          <>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Paste subreddit names separated by semicolons, e.g. <Text code>personalfinance; banking; investing</Text>
            </Paragraph>
            <Input.TextArea
              rows={4}
              placeholder="personalfinance; banking; investing; CreditCards"
              value={bulkSubText}
              onChange={e => setBulkSubText(e.target.value)}
              onBlur={e => {
                const parsed = e.target.value.split(';').map(s => s.trim()).filter(Boolean)
                setSubreddits(parsed.length ? parsed : [''])
              }}
            />
          </>
        ) : (
          <>
            {subreddits.map((sub, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <Input
                  addonBefore="r/"
                  placeholder="personalfinance"
                  value={sub}
                  onChange={e => updateSubreddit(idx, e.target.value)}
                  style={{ flex: 1, maxWidth: 350 }}
                />
                <Button
                  icon={<EyeOutlined />}
                  size="small"
                  disabled={!sub.trim()}
                  onClick={() => window.open(`https://old.reddit.com/r/${encodeURIComponent(sub.trim())}`, '_blank')}
                  title="Open subreddit on Reddit"
                />
                {subreddits.length > 1 && (
                  <Button icon={<MinusCircleOutlined />} size="small" danger onClick={() => removeSubreddit(idx)} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={addSubreddit}>
              Add Subreddit
            </Button>
          </>
        )}
      </Card>

      <Card title="Search Queries" size="small" style={{ marginBottom: 16 }}
        extra={<Switch size="small" checked={bulkQueries} onChange={v => {
          if (v) setBulkQueryText(searchQueries.filter(Boolean).join('; '))
          setBulkQueries(v)
        }} checkedChildren="Bulk" unCheckedChildren="List" />}
      >
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          {cartesianMode
            ? 'Each search query will be searched within EACH subreddit above (cartesian product).'
            : 'Optionally add Reddit-wide search queries to find relevant discussions across all subreddits.'}
        </Paragraph>
        {bulkQueries ? (
          <>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Paste search queries separated by semicolons, e.g. <Text code>account opening; onboarding; customer service</Text>
            </Paragraph>
            <Input.TextArea
              rows={4}
              placeholder="account opening; onboarding; customer service; mobile banking"
              value={bulkQueryText}
              onChange={e => setBulkQueryText(e.target.value)}
              onBlur={e => {
                const parsed = e.target.value.split(';').map(s => s.trim()).filter(Boolean)
                setSearchQueries(parsed.length ? parsed : [''])
              }}
            />
          </>
        ) : (
          <>
            {searchQueries.map((q, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                <Input
                  addonBefore={<SearchOutlined />}
                  placeholder="Acme Corp review"
                  value={q}
                  onChange={e => updateSearchQuery(idx, e.target.value)}
                  style={{ flex: 1, maxWidth: 400 }}
                />
                <Button
                  icon={<EyeOutlined />}
                  size="small"
                  disabled={!q.trim()}
                  onClick={() => window.open(`https://old.reddit.com/search?q=${encodeURIComponent(q.trim())}`, '_blank')}
                  title="Search on Reddit"
                />
                {searchQueries.length > 1 && (
                  <Button icon={<MinusCircleOutlined />} size="small" danger onClick={() => removeSearchQuery(idx)} />
                )}
              </div>
            ))}
            <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={addSearchQuery}>
              Add Search Query
            </Button>
          </>
        )}
        <Divider style={{ margin: '12px 0' }} />
        <Space size={16} align="center">
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Search Mode</Text>
            <Tooltip title="When ON, each search query is searched within each subreddit (cartesian join). When OFF, subreddits and search queries are independent.">
              <Switch
                checked={cartesianMode}
                onChange={v => setCartesianMode(v)}
                checkedChildren="Cartesian"
                unCheckedChildren="Independent"
              />
            </Tooltip>
          </div>
        </Space>
      </Card>

      <Card title="Discovery Settings" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
          Controls how Reddit posts are discovered. Subreddit settings apply when browsing subreddits directly. Search settings apply to search queries.
        </Paragraph>

        <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>Date Filtering</Text>
        <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
          Choose one approach. The <b>dropdown</b> uses Reddit's built-in time filter (fast, applied server-side).
          The <b>custom range</b> filters posts by their creation date after discovery (more precise, slower).
          If both are set, both are applied.
        </Paragraph>
        <Space wrap size={16} style={{ marginBottom: 16 }}>
          <div>
            <Tooltip title="Reddit's built-in server-side time filter. Applied AT SEARCH TIME by Reddit — only posts from within this window appear in results. 'Past Year' means Reddit only returns posts from the last 12 months, so older discussions are invisible. Use 'All Time' to see everything Reddit has indexed. Default: Past Year.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Search Time (Reddit API) ⓘ</Text>
            </Tooltip>
            <Select value={searchTimeFilter} onChange={v => setSearchTimeFilter(v)} style={{ width: 140 }}
              options={[
                { value: 'day', label: 'Past 24h' },
                { value: 'week', label: 'Past Week' },
                { value: 'month', label: 'Past Month' },
                { value: 'year', label: 'Past Year' },
                { value: 'all', label: 'All Time' },
              ]} />
          </div>
          <Divider type="vertical" style={{ height: 48 }} />
          <div>
            <Tooltip title="Client-side date filter. Posts discovered with a creation date BEFORE this date are silently skipped. Applied after download, so Reddit pages are still fetched (costs time) but filtered posts are discarded. Format: YYYY-MM-DD. Leave blank for no lower bound.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Custom From ⓘ</Text>
            </Tooltip>
            <Input
              placeholder="YYYY-MM-DD"
              value={dateFrom}
              onChange={e => setDateFrom(e.target.value)}
              style={{ width: 140 }}
            />
          </div>
          <div>
            <Tooltip title="Client-side date filter. Posts discovered with a creation date AFTER this date are silently skipped. Applied after download. Format: YYYY-MM-DD. Leave blank for no upper bound.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Custom To ⓘ</Text>
            </Tooltip>
            <Input
              placeholder="YYYY-MM-DD"
              value={dateTo}
              onChange={e => setDateTo(e.target.value)}
              style={{ width: 140 }}
            />
          </div>
        </Space>

        <Divider style={{ margin: '8px 0 12px' }} />
        <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>Sorting & Limits</Text>
        <Space wrap size={16}>
          <div>
            <Tooltip title="Controls the order of posts when browsing a subreddit directly (not search). 'New' = most recent first (best for completeness). 'Hot' = Reddit's trending algorithm. 'Top' = highest-scoring posts (enables the time window selector). 'Rising' = recently gaining upvotes. Default: New. This does NOT affect search queries — those use Search Sort.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Subreddit Sort ⓘ</Text>
            </Tooltip>
            <Select value={sort} onChange={v => setSort(v)} style={{ width: 120 }}
              options={[
                { value: 'new', label: 'New' }, { value: 'hot', label: 'Hot' },
                { value: 'top', label: 'Top' }, { value: 'rising', label: 'Rising' },
              ]} />
          </div>
          {sort === 'top' && (
            <div>
              <Tooltip title="When Subreddit Sort is 'Top', this controls the time window. 'All Time' shows the highest-scoring posts ever. 'Past Year' etc. limits to that period. Only applies to subreddit browsing with sort=Top.">
                <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Subreddit Time ⓘ</Text>
              </Tooltip>
              <Select value={timeFilter} onChange={v => setTimeFilter(v)} style={{ width: 120 }}
                options={[
                  { value: 'hour', label: 'Past Hour' }, { value: 'day', label: 'Past 24h' },
                  { value: 'week', label: 'Past Week' }, { value: 'month', label: 'Past Month' },
                  { value: 'year', label: 'Past Year' }, { value: 'all', label: 'All Time' },
                ]} />
            </div>
          )}
          <div>
            <Tooltip title="Controls how Reddit ranks search results. 'Relevance' = Reddit's algorithm (often returns FEWER pages — typically 4-6 pages max). 'New' = most recent first (usually returns MORE pages, better for completeness). 'Top' = highest score. 'Comments' = most commented. IMPORTANT: 'Relevance' can significantly limit the number of results returned by Reddit's search index. If you're getting fewer results than expected, try 'New'. Default: Relevance.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Search Sort ⓘ</Text>
            </Tooltip>
            <Select value={searchSort} onChange={v => setSearchSort(v)} style={{ width: 120 }}
              options={[
                { value: 'relevance', label: 'Relevance' },
                { value: 'top', label: 'Top' },
                { value: 'new', label: 'New' },
                { value: 'comments', label: 'Comments' },
              ]} />
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Max Posts per Query</Text>
            <Tooltip title="Maximum posts to discover PER individual source (each subreddit listing or search query is a separate source). 0 = no per-source cap (pages through up to ~1000 results per source, 25 posts/page, max 40 pages). Reddit's search index is incomplete — it often stops returning results after 4-10 pages regardless of this setting. Duplicate URLs across sources are automatically deduped. Posts filtered out by score/comment/date minimums do NOT count toward this cap. Default: 0 (no limit).">
              <InputNumber min={0} max={5000} value={maxPostsPerSearch} onChange={v => setMaxPostsPerSearch(v ?? 0)} style={{ width: 100 }} />
            </Tooltip>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Concurrent Workers</Text>
            <Tooltip title="Number of parallel HTTP connections during discovery. Each worker fetches one Reddit page at a time. More workers = faster discovery but higher risk of Reddit rate limiting (429 errors) which causes pages to be silently skipped. Recommended: 1-2 for small runs, 3-4 for large runs. Note: during fetch/scrape phases, the backend defaults to 1 worker if not explicitly set. Default: 4.">
              <InputNumber min={1} max={10} value={maxWorkers} onChange={v => setMaxWorkers(v ?? 4)} style={{ width: 100 }} />
            </Tooltip>
          </div>
          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Rate Limit (sec)</Text>
            <Tooltip title="Minimum seconds between consecutive HTTP requests per worker. Reddit aggressively rate-limits below ~1 second (returns 429 Too Many Requests). During discovery, pages that hit rate limits are retried up to 4 times, but persistent 429s cause that source to be skipped entirely with only a log warning. During fetch/scrape, backend defaults to 2.5s if not set, which is slower but safer. Recommended: 1.5-2.0 for discovery, 2.0-3.0 for fetch/scrape. Default: 1.5.">
              <InputNumber min={0.5} max={10} step={0.5} value={rateLimit} onChange={v => setRateLimit(v ?? 1.5)} style={{ width: 100 }} />
            </Tooltip>
          </div>
        </Space>
      </Card>

      <Space size={12}>
        <Button
          type="primary" size="large" icon={<RocketOutlined />}
          onClick={handleCreateJob} loading={loading}
          disabled={!selectedProject}
        >
          Start Discovery
        </Button>
        <Button size="large" icon={<DownloadOutlined />} onClick={handleExport}>
          Export Config
        </Button>
        <Button size="large" icon={<UploadOutlined />} onClick={() => fileInputRef.current?.click()}>
          Import Config
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          style={{ display: 'none' }}
          onChange={handleImport}
        />
      </Space>
    </div>
  )
}

// =====================================================
// Datasets Tab (unified view: job list + inline new dataset creation + pipeline)
// =====================================================
function DatasetsTab({ jobs, loadJobs, selectedProject, projects, setHelpContext }) {
  const [showNewDataset, setShowNewDataset] = useState(false)
  const [selectedJobId, setSelectedJobId] = useState(null)
  const [activeSubTab, setActiveSubTab] = useState('pipeline')

  // Incremental discover state
  const [incrSubreddits, setIncrSubreddits] = useState('')
  const [incrQueries, setIncrQueries] = useState('')
  const [incrCrossExistingQueries, setIncrCrossExistingQueries] = useState(false)
  const [incrCrossExistingSubs, setIncrCrossExistingSubs] = useState(false)
  const [incrLoading, setIncrLoading] = useState(false)
  const [incrPhaseLoading, setIncrPhaseLoading] = useState(null) // 'fetch'|'filter'|'scrape'|'all'

  // Auto-select first job if none selected
  useEffect(() => {
    if (!selectedJobId && jobs.length > 0) {
      setSelectedJobId(jobs[0].id)
    }
  }, [jobs])

  // Clear selection when project changes
  useEffect(() => {
    setSelectedJobId(null)
    setShowNewDataset(false)
  }, [selectedProject])

  const selectedJob = jobs.find(j => j.id === selectedJobId)

  // Check if job allows incremental operations
  const canIncremental = (job) => {
    if (!job) return false
    const allowed = new Set(['discovered', 'fetched', 'filtered', 'scraped', 'done', 'failed'])
    return allowed.has(job.status)
  }

  const handleIncrementalDiscover = async () => {
    if (!selectedJob) return
    const subs = incrSubreddits.split(';').map(s => s.trim()).filter(Boolean)
    const queries = incrQueries.split(';').map(q => q.trim()).filter(Boolean)
    if (subs.length === 0 && queries.length === 0) {
      message.warning('Add at least one new subreddit or query')
      return
    }
    setIncrLoading(true)
    try {
      const res = await api.post(`/jobs/${selectedJob.id}/incremental-discover`, {
        subreddits: subs,
        search_queries: queries,
        cross_existing_queries: incrCrossExistingQueries,
        cross_existing_subs: incrCrossExistingSubs,
      })
      message.success(res.data.detail || 'Incremental discovery started')
      setIncrSubreddits('')
      setIncrQueries('')
      setIncrCrossExistingQueries(false)
      setIncrCrossExistingSubs(false)
      setTimeout(loadJobs, 1500)
    } catch (e) {
      message.error(e.response?.data?.detail || 'Failed to start incremental discovery')
    }
    setIncrLoading(false)
  }

  const handleIncrementalPhase = async (phase) => {
    if (!selectedJob) return
    setIncrPhaseLoading(phase)
    try {
      const endpoint = phase === 'all'
        ? `/jobs/${selectedJob.id}/incremental-all`
        : `/jobs/${selectedJob.id}/incremental-${phase}`
      const res = await api.post(endpoint)
      message.success(res.data.detail || `Incremental ${phase} started`)
      setTimeout(loadJobs, 1500)
    } catch (e) {
      message.error(e.response?.data?.detail || `Failed to start incremental ${phase}`)
    }
    setIncrPhaseLoading(null)
  }

  const jobLabel = (job) => {
    const cfg = job.config || {}
    const subs = cfg.subreddits?.filter(Boolean) || []
    const queries = cfg.search_queries?.filter(Boolean) || []
    const parts = []
    if (subs.length > 0) parts.push(`r/${subs.slice(0, 3).join(', r/')}${subs.length > 3 ? ` +${subs.length - 3}` : ''}`)
    if (queries.length > 0) parts.push(`${queries.length} quer${queries.length === 1 ? 'y' : 'ies'}`)
    return parts.length > 0 ? parts.join(' · ') : job.source_type
  }

  const statusIcon = (status) => {
    if (['done'].includes(status)) return <Badge status="success" />
    if (['failed'].includes(status)) return <Badge status="error" />
    if (['discovering', 'fetching', 'filtering', 'scraping', 'combining', 'running'].includes(status)) return <Badge status="processing" />
    return <Badge status="default" />
  }

  const renderIncrementalPanel = () => {
    if (!selectedJob || !canIncremental(selectedJob)) return null
    const cfg = selectedJob.config || {}
    const existingSubs = cfg.subreddits?.filter(Boolean) || []
    const existingQueries = cfg.search_queries?.filter(Boolean) || []
    const isCartesian = !!cfg.cartesian_mode
    const isActive = ['discovering', 'fetching', 'filtering', 'scraping', 'combining', 'running'].includes(selectedJob.status)

    return (
      <Card size="small" title="Incremental Update" style={{ marginTop: 12, borderColor: '#91caff' }}>
        {/* Current sources summary */}
        <div style={{ marginBottom: 12 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Current sources{isCartesian ? ' (cartesian mode)' : ''}:
          </Text>
          <div style={{ marginTop: 4 }}>
            <Space size={4} wrap>
              {existingSubs.map(s => <Tag key={s} size="small">r/{s}</Tag>)}
              {existingQueries.map(q => <Tag key={q} size="small" color="blue">{q}</Tag>)}
            </Space>
          </div>
        </div>

        {/* Add new sources */}
        <div style={{ marginBottom: 12 }}>
          <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>Add New Sources</Text>
          {isCartesian && (
            <Alert type="info" showIcon style={{ marginBottom: 8, padding: '4px 12px' }}
              message={<Text style={{ fontSize: 12 }}>Cartesian mode — new subs × new queries will be cross-joined. Use the checkboxes below to also cross with existing sources.</Text>}
            />
          )}
          <div style={{ display: 'flex', gap: 16 }}>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>New Subreddits (semicolon-separated)</Text>
                {existingSubs.length > 0 && (
                  <Button type="link" size="small" style={{ padding: 0, fontSize: 11, height: 'auto' }}
                    onClick={() => setIncrSubreddits(existingSubs.join('; '))}>
                    Re-use existing
                  </Button>
                )}
              </div>
              <Input.TextArea
                rows={2} size="small"
                placeholder="personalfinance; CreditCards; banking"
                value={incrSubreddits}
                onChange={e => setIncrSubreddits(e.target.value)}
              />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>New Search Queries (semicolon-separated)</Text>
                {existingQueries.length > 0 && (
                  <Button type="link" size="small" style={{ padding: 0, fontSize: 11, height: 'auto' }}
                    onClick={() => setIncrQueries(existingQueries.join('; '))}>
                    Re-use existing
                  </Button>
                )}
              </div>
              <Input.TextArea
                rows={2} size="small"
                placeholder="credit card reviews; bank fees complaint"
                value={incrQueries}
                onChange={e => setIncrQueries(e.target.value)}
              />
            </div>
          </div>
          {isCartesian && (existingSubs.length > 0 || existingQueries.length > 0) && (
            <div style={{ marginTop: 8, display: 'flex', gap: 16 }}>
              {existingQueries.length > 0 && (
                <Checkbox checked={incrCrossExistingQueries} onChange={e => setIncrCrossExistingQueries(e.target.checked)}>
                  <Text style={{ fontSize: 12 }}>Also cross new subs × existing queries ({existingQueries.length})</Text>
                </Checkbox>
              )}
              {existingSubs.length > 0 && (
                <Checkbox checked={incrCrossExistingSubs} onChange={e => setIncrCrossExistingSubs(e.target.checked)}>
                  <Text style={{ fontSize: 12 }}>Also cross existing subs ({existingSubs.length}) × new queries</Text>
                </Checkbox>
              )}
            </div>
          )}
          <div style={{ marginTop: 8 }}>
            <Button type="primary" size="small" icon={<PlusOutlined />}
              loading={incrLoading} disabled={isActive}
              onClick={handleIncrementalDiscover}>
              Discover New Sources
            </Button>
          </div>
        </div>

        <Divider style={{ margin: '12px 0' }} />

        {/* Run incremental phases on existing data */}
        <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>Run Incremental Phases</Text>
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
          Process only items not yet handled by each phase. Existing results are preserved.
        </Paragraph>
        <Space wrap>
          <Button size="small" icon={<PlayCircleOutlined />}
            loading={incrPhaseLoading === 'fetch'} disabled={isActive}
            onClick={() => handleIncrementalPhase('fetch')}>
            Fetch New
          </Button>
          <Button size="small" icon={<PlayCircleOutlined />}
            loading={incrPhaseLoading === 'filter'} disabled={isActive}
            onClick={() => handleIncrementalPhase('filter')}>
            Filter New
          </Button>
          <Button size="small" icon={<PlayCircleOutlined />}
            loading={incrPhaseLoading === 'scrape'} disabled={isActive}
            onClick={() => handleIncrementalPhase('scrape')}>
            Scrape New
          </Button>
          <Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={incrPhaseLoading === 'all'} disabled={isActive}
            onClick={() => handleIncrementalPhase('all')}>
            Run All (Fetch→Filter→Scrape→Combine)
          </Button>
        </Space>
      </Card>
    )
  }

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      <div style={{ display: 'flex', gap: 16 }}>
        {/* Left: Dataset list */}
        <div style={{ width: 280, flexShrink: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <Text strong>Datasets ({jobs.length})</Text>
            <Button
              type="primary" size="small" icon={<PlusOutlined />}
              disabled={!selectedProject}
              onClick={() => { setShowNewDataset(true); setSelectedJobId(null) }}
            >
              New
            </Button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {jobs.map(job => (
              <div
                key={job.id}
                onClick={() => { setSelectedJobId(job.id); setShowNewDataset(false); setActiveSubTab('pipeline') }}
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  cursor: 'pointer',
                  border: selectedJobId === job.id ? '1px solid #1677ff' : '1px solid #f0f0f0',
                  background: selectedJobId === job.id ? '#e6f4ff' : '#fafafa',
                  transition: 'all 0.15s',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                  {statusIcon(job.status)}
                  <Text strong style={{ fontSize: 12 }}>
                    {job.nickname || `${job.source_type === 'reddit' ? 'Reddit' : job.source_type} · ${job.id.slice(0, 8)}`}
                  </Text>
                </div>
                {job.nickname && (
                  <Text type="secondary" style={{ fontSize: 10, display: 'block', marginBottom: 1 }}>
                    {job.id.slice(0, 8)}
                    {job.default_entity && ` · ${job.default_entity}`}
                    {job.default_geography && ` · ${job.default_geography}`}
                  </Text>
                )}
                <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
                  {jobLabel(job)}
                </Text>
                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                  <Tag color={STATUS_COLORS[job.status] || 'default'} style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>
                    {job.status}
                  </Tag>
                  {job.total_discovered > 0 && (
                    <Text type="secondary" style={{ fontSize: 10 }}>
                      D:{job.total_discovered}
                      {job.total_fetched > 0 && ` F:${job.total_fetched}`}
                      {job.total_relevant > 0 && ` R:${job.total_relevant}`}
                      {job.total_scraped > 0 && ` S:${job.total_scraped}`}
                    </Text>
                  )}
                </div>
              </div>
            ))}
            {jobs.length === 0 && selectedProject && (
              <Text type="secondary" style={{ fontSize: 12, padding: 12, textAlign: 'center' }}>
                No datasets yet. Click "New" to create one.
              </Text>
            )}
          </div>
        </div>

        {/* Right: Content area */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {showNewDataset ? (
            <Card
              title="New Dataset — Reddit"
              size="small"
              extra={<Button size="small" onClick={() => { setShowNewDataset(false); if (jobs.length > 0) setSelectedJobId(jobs[0].id) }}>Cancel</Button>}
            >
              <DataSourcesTab
                selectedProject={selectedProject}
                loadJobs={() => { loadJobs(); setShowNewDataset(false) }}
              />
            </Card>
          ) : selectedJob ? (
            <div>
              {/* Editable dataset meta */}
              <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: 2, minWidth: 180 }}>
                    <Text type="secondary" style={{ fontSize: 11 }}>Nickname</Text>
                    <Input size="small" placeholder="Dataset nickname..."
                      value={selectedJob.nickname || ''}
                      onChange={e => {
                        const val = e.target.value
                        // Optimistic local update
                        selectedJob.nickname = val
                        // Debounced save handled on blur
                      }}
                      onBlur={e => {
                        api.patch(`/jobs/${selectedJob.id}/meta`, { nickname: e.target.value }).catch(() => {})
                        loadJobs()
                      }}
                      defaultValue={selectedJob.nickname || ''}
                      key={`nick-${selectedJob.id}`}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 140 }}>
                    <Text type="secondary" style={{ fontSize: 11 }}>Entity</Text>
                    <Input size="small" placeholder="e.g. Wells Fargo"
                      defaultValue={selectedJob.default_entity || ''}
                      onBlur={e => {
                        api.patch(`/jobs/${selectedJob.id}/meta`, { default_entity: e.target.value }).catch(() => {})
                        loadJobs()
                      }}
                      key={`ent-${selectedJob.id}`}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 140 }}>
                    <Text type="secondary" style={{ fontSize: 11 }}>Geography</Text>
                    <Input size="small" placeholder="e.g. US"
                      defaultValue={selectedJob.default_geography || ''}
                      onBlur={e => {
                        api.patch(`/jobs/${selectedJob.id}/meta`, { default_geography: e.target.value }).catch(() => {})
                        loadJobs()
                      }}
                      key={`geo-${selectedJob.id}`}
                    />
                  </div>
                </div>
              </div>
              <PipelineTab
                jobs={[selectedJob]}
                loadJobs={loadJobs}
                selectedProject={selectedProject}
                projects={projects}
                singleJobMode
                setHelpContext={setHelpContext}
              />
              {renderIncrementalPanel()}
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: '#999' }}>
              <Text type="secondary">Select a dataset from the list or create a new one.</Text>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// =====================================================
// Pipeline Tab (jobs list + step-through + review/approve)
// =====================================================
function PipelineTab({ jobs, loadJobs, selectedProject, projects, singleJobMode = false, setHelpContext }) {
  const [reviewData, setReviewData] = useState({})  // jobId -> items[]
  const [loadingReview, setLoadingReview] = useState({})
  const [approvalChanges, setApprovalChanges] = useState({})  // jobId -> { url: bool }
  const [showLogs, setShowLogs] = useState({})  // jobId -> bool
  const [logLines, setLogLines] = useState({})  // jobId -> string[]
  const logTimers = useRef({})  // jobId -> intervalId
  const [editingTopics, setEditingTopics] = useState({})  // jobId -> string[]
  const [topicInput, setTopicInput] = useState({})  // jobId -> string
  const [editingFilterPrompt, setEditingFilterPrompt] = useState({})  // jobId -> string
  const [forkTopics, setForkTopics] = useState({})  // jobId -> string[]
  const [forkInput, setForkInput] = useState({})  // jobId -> string
  const [showFork, setShowFork] = useState({})  // jobId -> bool
  const [showExplorer, setShowExplorer] = useState({})  // jobId -> bool
  const [explorerData, setExplorerData] = useState({})  // jobId -> { items, total, page, per_page }
  const [explorerLoading, setExplorerLoading] = useState({})
  const [explorerFilter, setExplorerFilter] = useState({})  // jobId -> { status, q }
  const [explorerExpanded, setExplorerExpanded] = useState({})  // jobId -> Set(url)
  const [refreshingProgress, setRefreshingProgress] = useState({})  // jobId -> bool

  const loadReview = async (jobId) => {
    setLoadingReview(prev => ({ ...prev, [jobId]: true }))
    try {
      const res = await api.get(`/jobs/${jobId}/review`)
      setReviewData(prev => ({ ...prev, [jobId]: res.data }))
    } catch {
      message.error('Failed to load review data')
    }
    setLoadingReview(prev => ({ ...prev, [jobId]: false }))
  }

  const toggleLogs = (jobId) => {
    setShowLogs(prev => {
      const next = { ...prev, [jobId]: !prev[jobId] }
      if (next[jobId]) {
        // Start polling logs
        fetchLogs(jobId)
        logTimers.current[jobId] = setInterval(() => fetchLogs(jobId), 2000)
      } else {
        // Stop polling
        if (logTimers.current[jobId]) clearInterval(logTimers.current[jobId])
        delete logTimers.current[jobId]
      }
      return next
    })
  }

  const fetchLogs = async (jobId) => {
    try {
      const res = await api.get(`/jobs/${jobId}/logs`, { params: { tail: 200 } })
      setLogLines(prev => ({ ...prev, [jobId]: res.data.lines || [] }))
    } catch { /* ignore */ }
  }

  const fetchExplorer = async (jobId, page = 1, overrideFilter) => {
    setExplorerLoading(prev => ({ ...prev, [jobId]: true }))
    try {
      const f = overrideFilter || explorerFilter[jobId] || {}
      const res = await api.get(`/jobs/${jobId}/discovered`, {
        params: {
          page,
          per_page: 15,
          stage: f.stage || 'all',
          q: f.q || '',
          sort_by: f.sort_by || 'score',
          sort_dir: f.sort_dir || 'desc',
        }
      })
      setExplorerData(prev => ({ ...prev, [jobId]: res.data }))
    } catch {
      message.error('Failed to load discovered items')
    }
    setExplorerLoading(prev => ({ ...prev, [jobId]: false }))
  }

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      Object.values(logTimers.current).forEach(clearInterval)
    }
  }, [])

  const PHASE_GUIDANCE = {
    pending: { type: 'info', msg: 'Job created. Discovery is starting — please wait.' },
    discovering: { type: 'info', msg: 'Scanning Reddit for threads matching your sources. This takes a few minutes — you can watch progress in the logs below.' },
    discovered: { type: 'success', msg: 'Discovery complete! Proceed to the Fetch step to download post content, or re-discover with different settings to find more threads.' },
    fetching: { type: 'info', msg: 'Fetching full post body and top comments for each discovered thread. Check progress below.' },
    fetched: { type: 'success', msg: 'Fetch complete. Configure filter settings below (mode, keywords, threshold), then click "Run Filter".' },
    filtering: { type: 'info', msg: 'Filtering threads for relevance. This may take a few minutes for large batches.' },
    filtered: { type: 'success', msg: 'Filtering done! Click "Review & Adjust" to tweak the threshold, or "Scrape Comments" for incomplete threads, or "Combine" to go straight to DB.' },
    scraping: { type: 'info', msg: 'Fetching additional comments for threads that were not fully downloaded. Please wait...' },
    scraped: { type: 'success', msg: 'All comments gathered. Click "Combine to DB" to merge everything into the database for analysis.' },
    combining: { type: 'info', msg: 'Combining data and writing to the database. Please wait...' },
    running: { type: 'info', msg: 'Running full pipeline automatically. Watch progress in the logs below.' },
    done: { type: 'success', msg: 'All done! Head to the Analysis tab to run sentiment, keyword, and topic analysis on the scraped data.' },
    failed: { type: 'error', msg: 'This step failed. Check the logs for details, then Resume or Reset to try again.' },
  }

  const handleSaveTopics = async (jobId) => {
    try {
      await api.patch(`/jobs/${jobId}/config`, { config: { filter_topics: editingTopics[jobId] || [] } })
      message.success('Filter topics updated')
      loadJobs()
    } catch { message.error('Failed to save topics') }
  }

  const handleSaveFilterPrompt = async (jobId) => {
    try {
      await api.patch(`/jobs/${jobId}/config`, { config: { filter_prompt: editingFilterPrompt[jobId] || '' } })
      message.success('Filter prompt updated')
      loadJobs()
    } catch { message.error('Failed to save filter prompt') }
  }

  const handleFork = async (jobId) => {
    try {
      await api.post(`/jobs/${jobId}/fork`, { filter_topics: forkTopics[jobId] || [] })
      message.success('Job forked — new job created with shared discovery data')
      setShowFork(prev => ({ ...prev, [jobId]: false }))
      loadJobs()
    } catch (err) {
      message.error(`Fork failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  const addTopic = (jobId, stateMap, setStateMap, inputMap, setInputMap) => {
    const val = (inputMap[jobId] || '').trim()
    if (!val) return
    const current = stateMap[jobId] || []
    if (!current.includes(val)) {
      setStateMap(prev => ({ ...prev, [jobId]: [...current, val] }))
    }
    setInputMap(prev => ({ ...prev, [jobId]: '' }))
  }

  const removeTopic = (jobId, topic, stateMap, setStateMap) => {
    setStateMap(prev => ({ ...prev, [jobId]: (prev[jobId] || []).filter(t => t !== topic) }))
  }

  const handleAction = async (jobId, action) => {
    try {
      await api.post(`/jobs/${jobId}/${action}`)
      message.success(`${action} triggered`)
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Filter run management
  const [filterRuns, setFilterRuns] = useState({})  // jobId -> { runs: [...] }

  const loadFilterRuns = async (jobId) => {
    try {
      const res = await api.get(`/jobs/${jobId}/filter-runs`)
      setFilterRuns(prev => ({ ...prev, [jobId]: res.data }))
    } catch { /* silent */ }
  }

  const handleFilterRun = async (jobId, fresh) => {
    try {
      await api.post(`/jobs/${jobId}/filter`, { fresh })
      message.success(fresh ? 'Fresh filter started (old index archived)' : 'Filter started')
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  const handleSelectFilterRun = async (jobId, runId) => {
    try {
      const res = await api.post(`/jobs/${jobId}/filter-select/${runId}`)
      message.success(res.data.detail)
      setTimeout(loadJobs, 500)
      loadFilterRuns(jobId)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Skip filter — mark all fetched as relevant
  const handleSkipFilter = async (jobId) => {
    try {
      const res = await api.post(`/jobs/${jobId}/skip-filter`)
      message.success(res.data.detail)
      setTimeout(loadJobs, 500)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Pipeline tally snapshot
  const [pipelineTally, setPipelineTally] = useState({})  // jobId -> tally data
  const [tallyLoading, setTallyLoading] = useState({})

  const loadPipelineTally = async (jobId) => {
    setTallyLoading(prev => ({ ...prev, [jobId]: true }))
    try {
      const res = await api.get(`/jobs/${jobId}/pipeline-tally`)
      setPipelineTally(prev => ({ ...prev, [jobId]: res.data }))
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
    setTallyLoading(prev => ({ ...prev, [jobId]: false }))
  }

  const handleDetachedPhase = async (jobId, phase, extraOpts = {}) => {
    const cfg = jobs.find(j => j.id === jobId)?.config || {}
    const body = {
      phase,
      workers: jobSettings[jobId]?.max_workers ?? cfg.max_workers ?? 4,
      rate: jobSettings[jobId]?.rate_limit ?? cfg.rate_limit ?? 4.0,
      ...extraOpts,
    }
    if (phase === 'fetch') {
      body.fetch_full = jobSettings[jobId]?.fetch_full ?? cfg.fetch_full ?? false
      body.fetch_top_n = jobSettings[jobId]?.fetch_top_n ?? cfg.fetch_top_n ?? 0
      body.max_comments = jobSettings[jobId]?.max_comments ?? cfg.max_comments ?? 10
    }
    try {
      await api.post(`/jobs/${jobId}/run-detached`, body)
      message.success(`Detached ${phase} launched in new console window`)
      setTimeout(loadJobs, 1000)
    } catch (err) {
      message.error(`Failed: ${err.response?.data?.detail || err.message}`)
    }
  }

  // Legacy alias
  const handleDetachedFetch = (jobId) => handleDetachedPhase(jobId, 'fetch')

  const handleRefreshProgress = async (jobId) => {
    setRefreshingProgress(prev => ({ ...prev, [jobId]: true }))
    try {
      await api.post(`/jobs/${jobId}/refresh-progress`)
      await loadJobs()
      message.success('Progress refreshed from staging files')
    } catch (err) {
      message.error(`Refresh failed: ${err.response?.data?.detail || err.message}`)
    }
    setRefreshingProgress(prev => ({ ...prev, [jobId]: false }))
  }

  const toggleOverride = (jobId, url, value) => {
    setApprovalChanges(prev => ({
      ...prev,
      [jobId]: { ...(prev[jobId] || {}), [url]: value }
    }))
  }

  const submitApprovals = async (jobId) => {
    try {
      await api.post(`/jobs/${jobId}/approve`, { overrides: approvalChanges[jobId] || {} })
      message.success('Approvals saved — ready to scrape')
      setApprovalChanges(prev => ({ ...prev, [jobId]: {} }))
      setTimeout(loadJobs, 500)
    } catch {
      message.error('Failed to save approvals')
    }
  }

  // Phase view navigation — which phase's content panel is shown per job
  const [phaseView, setPhaseView] = useState({})  // jobId -> phase string
  const getPhaseView = (job) => phaseView[job.id] || BACKEND_PHASE_TO_UI[job.phase] || 'discover'

  // Sync help context with current phase view when job list changes
  useEffect(() => {
    if (setHelpContext && singleJobMode && jobs.length === 1) {
      const view = getPhaseView(jobs[0])
      setHelpContext(prev => {
        if (prev.pipelinePhaseView === view) return prev
        return { ...prev, pipelinePhaseView: view }
      })
    }
  }, [jobs.length, jobs[0]?.id, jobs[0]?.phase, jobs[0]?.status, phaseView])

  const handleStepClick = (job, stepIndex) => {
    const step = PHASE_STEPS[stepIndex]
    setPhaseView(prev => ({ ...prev, [job.id]: step }))
    if (setHelpContext) setHelpContext(prev => ({ ...prev, pipelinePhaseView: step }))
  }

  const handleRewind = (job, targetStep) => {
    const targetPhase = PHASE_TO_BACKEND[targetStep]
    Modal.confirm({
      title: `Rewind to "${targetStep}"?`,
      content: `This will discard data from steps after "${targetStep}" and let you re-run from that point.`,
      okText: 'Rewind',
      okType: 'danger',
      onOk: async () => {
        try {
          await api.post(`/jobs/${job.id}/rewind/${targetPhase}`)
          message.success(`Rewound to ${targetStep}`)
          setPhaseView(prev => ({ ...prev, [job.id]: targetStep }))
          setTimeout(loadJobs, 500)
        } catch (err) {
          message.error(`Rewind failed: ${err.response?.data?.detail || err.message}`)
        }
      },
    })
  }

  const getStepStates = (job) => {
    const s = job.status
    const phaseNum = { discover: 0, fetch: 1, filter: 2, scrape: 3, combine: 4, done: 5 }
    const curNum = phaseNum[job.phase] ?? 0
    const states = {}

    // discover
    if (s === 'discovering' || (s === 'running' && job.phase === 'discover')) states.discover = 'active'
    else if (job.total_discovered > 0) states.discover = 'done'
    else states.discover = 'pending'

    // fetch
    const fetched = job.total_fetched || 0
    if (s === 'fetching' || s === 'previewing' || (s === 'running' && job.phase === 'fetch')) states.fetch = 'active'
    else if (fetched > 0 && fetched >= job.total_discovered && job.total_discovered > 0) states.fetch = 'done'
    else if (fetched > 0) states.fetch = 'partial'
    else states.fetch = 'pending'

    // filter
    if (s === 'filtering' || (s === 'running' && job.phase === 'filter')) states.filter = 'active'
    else if (job.total_relevant > 0 && (curNum > phaseNum.filter || s === 'filtered')) states.filter = 'done'
    else states.filter = 'pending'

    // scrape
    if (s === 'scraping' || (s === 'running' && job.phase === 'scrape')) states.scrape = 'active'
    else if (job.total_scraped > 0 && (curNum > phaseNum.scrape || s === 'scraped')) states.scrape = 'done'
    else if (job.total_scraped > 0) states.scrape = 'partial'
    else states.scrape = 'pending'

    // combine
    if (s === 'combining' || (s === 'running' && job.phase === 'combine')) states.combine = 'active'
    else if (s === 'done') states.combine = 'done'
    else states.combine = 'pending'

    // Mark the failed step
    if (s === 'failed') {
      const failedStep = BACKEND_PHASE_TO_UI[job.phase] || job.phase
      if (failedStep in states) states[failedStep] = 'error'
    }

    return states
  }

  const renderPhaseSteps = (job) => {
    const states = getStepStates(job)
    const view = getPhaseView(job)

    const stateToStepProps = (state) => {
      switch (state) {
        case 'done': return { status: 'finish' }
        case 'partial': return {
          status: 'finish',
          icon: <span style={{
            width: 24, height: 24, borderRadius: '50%', display: 'inline-flex',
            alignItems: 'center', justifyContent: 'center',
            background: '#fff7e6', border: '2px solid #fa8c16', color: '#fa8c16',
            fontSize: 14, lineHeight: 1,
          }}>✓</span>,
        }
        case 'active': return { status: 'process' }
        case 'error': return { status: 'error' }
        default: return { status: 'wait' }
      }
    }

    return (
      <Steps
        size="small"
        current={PHASE_STEPS.indexOf(view)}
        items={PHASE_STEPS.map((step) => {
          const state = states[step] || 'pending'
          const props = stateToStepProps(state)
          const isViewed = step === view
          return {
            title: <span style={{
              fontWeight: isViewed ? 600 : 400,
              borderBottom: isViewed ? '2px solid #1890ff' : 'none',
              paddingBottom: 2,
            }}>{step.charAt(0).toUpperCase() + step.slice(1)}</span>,
            ...props,
            style: { cursor: 'pointer' },
          }
        })}
        onChange={(stepIndex) => handleStepClick(job, stepIndex)}
        style={{ marginBottom: 12 }}
      />
    )
  }

  const [jobSettings, setJobSettings] = useState({})  // jobId -> { max_workers, rate_limit }

  const getJobSetting = (jobId, key, fallback) => {
    if (jobSettings[jobId]?.[key] != null) return jobSettings[jobId][key]
    const cfg = jobs.find(j => j.id === jobId)?.config || {}
    return cfg[key] ?? fallback
  }

  const updateJobSetting = async (jobId, key, value) => {
    setJobSettings(prev => ({ ...prev, [jobId]: { ...prev[jobId], [key]: value } }))
    try {
      await api.patch(`/jobs/${jobId}/config`, { config: { [key]: value } })
    } catch { /* silent — will use local state */ }
  }

  const renderActions = (job, view) => {
    const buttons = []
    const s = job.status
    const isActive = ['discovering', 'fetching', 'filtering', 'scraping', 'combining', 'running'].includes(s)
    const failedPhase = job.phase || 'discover'

    // ── DISCOVER view ──
    if (view === 'discover') {
      if (s === 'pending') {
        buttons.push(
          <Button key="start" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'resume-discover')}>
            Start Discovery
          </Button>
        )
        buttons.push(
          <Tooltip key="discover-detached-tip" title="Launch discovery in a separate console window — survives tool restarts">
            <Button key="discover-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'discover')}>
              Discover (detached)
            </Button>
          </Tooltip>
        )
      }
      if (s === 'failed' && (failedPhase === 'discover' || !(job.error_message || '').includes('while'))) {
        buttons.push(
          <Button key="resume" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'resume-discover')}>
            Resume Discovery
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-discover-detached-tip" title="Resume discovery in a separate console window">
            <Button key="resume-discover-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'discover')}>
              Resume Discovery (detached)
            </Button>
          </Tooltip>
        )
      }
      // Re-discover — available once discovery is done (any post-discover status)
      if (['discovered', 'fetched', 'filtered', 'scraped', 'done'].includes(s) ||
          (s === 'failed' && failedPhase !== 'discover')) {
        buttons.push(
          <Tooltip key="rediscover-tip" title="Re-run discovery on the same sources with current settings (from Discovery Settings card). Existing discovered URLs are preserved (deduped), so this finds anything new that Reddit returns on a fresh pass.">
            <Button key="rediscover" size="small" icon={<ReloadOutlined />}
              onClick={async () => {
                const cfg = job.config || {}
                try {
                  await api.post(`/jobs/${job.id}/rediscover`, {
                    max_posts_per_search: getJobSetting(job.id, 'cfg_max_posts_per_search', cfg.max_posts_per_search ?? 0) || null,
                    max_pages: getJobSetting(job.id, 'cfg_max_pages', cfg.max_pages ?? 40),
                    search_time_filter: getJobSetting(job.id, 'cfg_search_time_filter', cfg.search_time_filter || 'year'),
                    search_sort: getJobSetting(job.id, 'cfg_search_sort', cfg.search_sort || 'relevance'),
                    sort: getJobSetting(job.id, 'cfg_sort', cfg.sort || 'new'),
                    time_filter: getJobSetting(job.id, 'cfg_time_filter', cfg.time_filter || 'all'),
                    min_score: getJobSetting(job.id, 'cfg_min_score', cfg.min_score ?? 0) || null,
                    min_comments: getJobSetting(job.id, 'cfg_min_comments', cfg.min_comments ?? 0) || null,
                    date_from: getJobSetting(job.id, 'cfg_date_from', cfg.date_from || '') || null,
                    date_to: getJobSetting(job.id, 'cfg_date_to', cfg.date_to || '') || null,
                  })
                  message.success('Re-discovery started')
                  setTimeout(loadJobs, 1000)
                } catch (err) { message.error(err.response?.data?.detail || 'Failed to start re-discovery') }
              }}>
              Re-discover
            </Button>
          </Tooltip>
        )
      }
    }

    // ── FETCH view ──
    if (view === 'fetch') {
      const showFetchControls = ['discovered', 'fetching'].includes(s) || (s === 'failed' && failedPhase === 'fetch')
      if (showFetchControls || s === 'discovered') {
        buttons.push(
          <span key="fetch-top" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Tooltip title="Only fetch the top N discovered posts, sorted by Reddit score (upvotes). 0 = fetch ALL discovered posts. If you discovered 500 posts but only want the most-discussed ones, set to e.g. 100. Posts are ranked by their score at discovery time. Default: 0 (fetch all).">
              <Text type="secondary" style={{ fontSize: 12 }}>Top N:</Text>
            </Tooltip>
            <InputNumber size="small" min={0} max={99999} style={{ width: 70 }}
              value={getJobSetting(job.id, 'fetch_top_n', 0)}
              onChange={v => updateJobSetting(job.id, 'fetch_top_n', v || 0)}
            />
          </span>
        )
        buttons.push(
          <span key="fetch-full" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Tooltip title="When ON: downloads the FULL post body + ALL comments in one pass (same as Scrape), then auto-combines into DB — bypassing Filter, Scrape, and Combine entirely. Use this for smaller datasets where you want everything in one step with no filtering. When OFF (default): fetches only a preview (post body + top ~10 comments). You then Filter for relevance, Scrape remaining comments, and Combine to DB. Default: OFF.">
              <Checkbox
                checked={getJobSetting(job.id, 'fetch_full', false)}
                onChange={e => updateJobSetting(job.id, 'fetch_full', e.target.checked)}
              >
                <Text style={{ fontSize: 12 }}>Full fetch</Text>
              </Checkbox>
            </Tooltip>
          </span>
        )
      }
      if (s === 'discovered') {
        buttons.push(
          <Button key="preview" size="small" icon={<EyeOutlined />} onClick={() => handleAction(job.id, 'preview')}>
            Fetch
          </Button>
        )
        buttons.push(
          <Tooltip key="detached-tip" title="Launch fetch in a separate console window — survives tool restarts">
            <Button key="detached" size="small" icon={<ExportOutlined />} onClick={() => handleDetachedFetch(job.id)}>
              Fetch (detached)
            </Button>
          </Tooltip>
        )
        buttons.push(
          <Button key="runall" size="small" type="primary" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'run-all')}>
            Auto (all steps)
          </Button>
        )
      }
      if (s === 'failed' && (failedPhase === 'fetch' || (job.error_message || '').includes('while fetching'))) {
        buttons.push(
          <Button key="resume-fetch" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'preview')}>
            Resume Fetch
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-fetch-detached-tip" title="Resume fetch in a separate console window — survives tool restarts">
            <Button key="resume-fetch-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedFetch(job.id)}>
              Resume Fetch (detached)
            </Button>
          </Tooltip>
        )
      }
    }

    // ── FILTER view ──
    if (view === 'filter') {
      if (s === 'previewed' || s === 'fetched') {
        buttons.push(
          <Button key="filter" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleFilterRun(job.id, false)}>
            Run Filter
          </Button>
        )
        buttons.push(
          <Tooltip key="filter-detached-tip" title="Launch filter in a separate console window — survives tool restarts">
            <Button key="filter-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'filter')}>
              Filter (detached)
            </Button>
          </Tooltip>
        )
        buttons.push(
          <Tooltip key="skip-filter-tip" title="Skip filtering — include ALL fetched threads and go straight to scrape">
            <Button key="skip-filter" size="small" icon={<ThunderboltOutlined />}
              onClick={() => handleSkipFilter(job.id)}>
              Skip Filter
            </Button>
          </Tooltip>
        )
      }
      if (['fetched', 'filtered', 'scraped', 'done'].includes(s)) {
        buttons.push(
          <Tooltip key="ingest-tip" title="Load fetched posts into DB so you can run analysis now (before full scrape)">
            <Button key="ingest" size="small" icon={<ThunderboltOutlined />}
              onClick={async () => {
                try {
                  const res = await api.post(`/jobs/${job.id}/ingest-preview`)
                  message.success(res.data.detail)
                  setTimeout(loadJobs, 500)
                } catch (err) { message.error(err.response?.data?.detail || 'Ingest failed') }
              }}>
              Ingest for Analysis
            </Button>
          </Tooltip>
        )
      }
      if (s === 'filtered') {
        buttons.push(
          <Tooltip key="refilter-tip" title="Archive current filter results and re-run with current settings on all items">
            <Button key="refilter" size="small" icon={<ReloadOutlined />}
              onClick={() => handleFilterRun(job.id, true)}>
              Re-filter (Fresh)
            </Button>
          </Tooltip>
        )
        buttons.push(
          <Button key="review" size="small" icon={<EyeOutlined />}
            loading={loadingReview[job.id]}
            onClick={() => loadReview(job.id)}>
            Review & Adjust
          </Button>
        )
      }
      if (s === 'failed' && (failedPhase === 'filter' || (job.error_message || '').includes('while filtering'))) {
        buttons.push(
          <Button key="resume-filter" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'filter')}>
            Resume Filter
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-filter-detached-tip" title="Resume filter in a separate console window">
            <Button key="resume-filter-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'filter')}>
              Resume Filter (detached)
            </Button>
          </Tooltip>
        )
      }
    }

    // ── SCRAPE view ──
    if (view === 'scrape') {
      if (s === 'filtered' || s === 'fetched') {
        if (s === 'fetched') {
          buttons.push(
            <Tooltip key="skip-filter-tip" title="Skip filtering — mark ALL fetched items as relevant, then scrape incomplete threads. Use this when you want everything without relevance filtering.">
              <Button key="skip-filter-scrape" size="small" type="primary" icon={<PlayCircleOutlined />}
                onClick={async () => {
                  try {
                    await api.post(`/jobs/${job.id}/skip-filter`)
                    message.success('Filter skipped — all items marked relevant. Starting scrape...')
                    await api.post(`/jobs/${job.id}/scrape`)
                    message.success('Scrape started')
                    setTimeout(loadJobs, 1000)
                  } catch (err) { message.error(err.response?.data?.detail || 'Failed') }
                }}>
                Skip Filter &amp; Scrape
              </Button>
            </Tooltip>
          )
        } else {
          buttons.push(
            <Button key="scrape" size="small" type="primary" icon={<PlayCircleOutlined />} onClick={() => handleAction(job.id, 'scrape')}>
              Scrape Comments
            </Button>
          )
        }
        buttons.push(
          <Tooltip key="scrape-detached-tip" title="Launch scrape in a separate console window — survives tool restarts">
            <Button key="scrape-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'scrape')}>
              Scrape (detached)
            </Button>
          </Tooltip>
        )
        buttons.push(
          <Button key="combine-direct" size="small" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'combine')}>
            Skip to Combine
          </Button>
        )
      }
      if (s === 'done' && job.total_relevant > 0 && (job.total_scraped || 0) < job.total_relevant) {
        buttons.push(
          <Button key="retry-scrape" size="small" icon={<ReloadOutlined />}
            onClick={() => handleAction(job.id, 'scrape')}>
            Retry Failed ({job.total_relevant - (job.total_scraped || 0)} remaining)
          </Button>
        )
      }
      if (s === 'failed' && (failedPhase === 'scrape' || (job.error_message || '').includes('while scraping'))) {
        buttons.push(
          <Button key="resume-scrape" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'scrape')}>
            Resume Scrape
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-scrape-detached-tip" title="Resume scrape in a separate console window">
            <Button key="resume-scrape-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'scrape')}>
              Resume Scrape (detached)
            </Button>
          </Tooltip>
        )
      }
    }

    // ── COMBINE view ──
    if (view === 'combine') {
      if (s === 'scraped' || s === 'filtered') {
        buttons.push(
          <Button key="combine" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'combine')}>
            Combine to DB
          </Button>
        )
        buttons.push(
          <Tooltip key="combine-detached-tip" title="Launch combine in a separate console window — survives tool restarts">
            <Button key="combine-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'combine')}>
              Combine (detached)
            </Button>
          </Tooltip>
        )
      }
      if (s === 'failed' && (failedPhase === 'combine' || (job.error_message || '').includes('while combining'))) {
        buttons.push(
          <Button key="resume-combine" size="small" type="primary" icon={<PlayCircleOutlined />}
            onClick={() => handleAction(job.id, 'combine')}>
            Resume Combine
          </Button>
        )
        buttons.push(
          <Tooltip key="resume-combine-detached-tip" title="Resume combine in a separate console window">
            <Button key="resume-combine-detached" size="small" icon={<ExportOutlined />}
              onClick={() => handleDetachedPhase(job.id, 'combine')}>
              Resume Combine (detached)
            </Button>
          </Tooltip>
        )
      }
    }

    // ── Global: Stop + Confirm Stopped for any active phase ──
    if (isActive) {
      buttons.push(
        <Button key="cancel" size="small" danger icon={<PauseCircleOutlined />}
          onClick={() => { handleAction(job.id, 'cancel'); }}>
          Stop
        </Button>
      )
      buttons.push(
        <Tooltip key="force-fail-tip" title="If the detached process is already dead but the job still shows as running, click to confirm it's stopped.">
          <Button key="force-fail" size="small" danger type="dashed"
            onClick={async () => {
              try {
                const res = await api.post(`/jobs/${job.id}/force-fail`)
                message.success(res.data.detail)
                setTimeout(loadJobs, 500)
              } catch (err) { message.error('Failed to mark job') }
            }}>
            Confirm Stopped
          </Button>
        </Tooltip>
      )
    }

    // ── Global: Reset for failed jobs ──
    if (s === 'failed') {
      buttons.push(
        <Button key="reset" size="small" icon={<ReloadOutlined />} danger
          onClick={() => {
            Modal.confirm({
              title: 'Reset this dataset?',
              content: 'This will DELETE all staging data (discovered, fetched, filtered, scraped) and start the job over from scratch. This cannot be undone. If you only want to retry the failed step, use Resume instead.',
              okText: 'Reset Everything',
              okType: 'danger',
              cancelText: 'Cancel',
              onOk: () => handleAction(job.id, 'reset'),
            })
          }}>
          Reset
        </Button>
      )
    }

    // Worker/rate settings — only show for fetch, filter, scrape views (not discover or combine)
    const showSettings = ['fetch', 'filter', 'scrape'].includes(view) && !['done'].includes(s)

    return (
      <div>
        {showSettings && (
          <Space size={12} style={{ marginBottom: 8 }} wrap>
            <span>
              <Tooltip title={`Parallel HTTP connections for this phase. More = faster but higher risk of Reddit 429 rate limits. For fetch/scrape: Reddit is stricter, recommend 1-3. For filter (LLM): no Reddit limit, can use 4-8. If not explicitly set, backend defaults to 1 for fetch/scrape. Default shown: 4.`}>
                <Text type="secondary" style={{ fontSize: 12 }}>Workers ⓘ: </Text>
              </Tooltip>
              <InputNumber size="small" min={1} max={10} style={{ width: 60 }}
                value={getJobSetting(job.id, 'max_workers', 4)}
                onChange={v => updateJobSetting(job.id, 'max_workers', v || 4)}
                disabled={isActive}
              />
            </span>
            <span>
              <Tooltip title="Minimum seconds between HTTP requests per worker. Reddit aggressively rate-limits below ~1s (429 errors). During fetch/scrape, the backend defaults to 2.5s if not set here. If you see 403/429 errors in logs, increase this. Recommended: 1.5-2.0 for discovery, 2.5-4.0 for fetch/scrape. Default shown: 1.5s.">
                <Text type="secondary" style={{ fontSize: 12 }}>Rate limit ⓘ: </Text>
              </Tooltip>
              <InputNumber size="small" min={0.5} max={10} step={0.5} style={{ width: 65 }}
                value={getJobSetting(job.id, 'rate_limit', 1.5)}
                onChange={v => updateJobSetting(job.id, 'rate_limit', v || 1.5)}
                disabled={isActive}
              /> <Text type="secondary" style={{ fontSize: 12 }}>sec</Text>
            </span>
            <Tooltip key="refresh-progress-tip" title="Recount progress directly from staging files (useful for detached runs)">
              <Button key="refresh-progress" size="small" icon={<ReloadOutlined />}
                loading={!!refreshingProgress[job.id]}
                onClick={() => handleRefreshProgress(job.id)}>
                Refresh Progress
              </Button>
            </Tooltip>
          </Space>
        )}
        {buttons.length > 0 && <Space size="small" wrap>{buttons}</Space>}
      </div>
    )
  }

  const renderLogViewer = (job) => {
    if (!showLogs[job.id]) return null
    const lines = logLines[job.id] || []
    return (
      <div style={{ marginTop: 8 }}>
        <div style={{
          background: '#1e1e1e', color: '#d4d4d4', fontFamily: 'Consolas, monospace',
          fontSize: 12, padding: '8px 12px', borderRadius: 6, maxHeight: 300,
          overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.6,
        }}
        ref={el => { if (el) el.scrollTop = el.scrollHeight }}
        >
          {lines.length === 0
            ? <span style={{ color: '#888' }}>No log output yet...</span>
            : lines.map((line, i) => {
                let color = '#d4d4d4'
                if (line.includes('[ERROR]')) color = '#f44747'
                else if (line.includes('[WARNING]')) color = '#cca700'
                else if (line.includes('complete') || line.includes('Complete')) color = '#6a9955'
                return <div key={i} style={{ color }}>{line}</div>
              })
          }
        </div>
      </div>
    )
  }

  const renderReviewTable = (job) => {
    const items = reviewData[job.id]
    if (!items) return null

    const changes = approvalChanges[job.id] || {}
    const relevant = items.filter(i => {
      if (i.url in changes) return changes[i.url]
      return i.relevant
    })

    const columns = [
      {
        title: 'Include', width: 70, align: 'center',
        render: (_, item) => {
          const current = item.url in changes ? changes[item.url] : item.relevant
          return (
            <Switch size="small" checked={current}
              onChange={v => toggleOverride(job.id, item.url, v)} />
          )
        }
      },
      {
        title: 'Title', dataIndex: 'title', ellipsis: true,
        render: (v, item) => (
          <Tooltip title={item.body?.slice(0, 300) || item.snippet}>
            <Text>{v}</Text>
          </Tooltip>
        ),
      },
      {
        title: 'Score', dataIndex: 'relevance_score', width: 70, align: 'right',
        render: v => <Text type={v >= 0.5 ? 'success' : 'secondary'}>{(v || 0).toFixed(2)}</Text>
      },
      {
        title: 'Reason', dataIndex: 'reason', ellipsis: true, width: 200,
        render: v => <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text>
      },
      {
        title: 'Comments', width: 90, align: 'right',
        render: (_, item) => item.top_comments?.length || 0,
      },
    ]

    return (
      <div style={{ marginTop: 8 }}>
        <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text type="secondary">{relevant.length} / {items.length} items selected</Text>
          <Space>
            <Button size="small" onClick={() => {
              const all = {}; items.forEach(i => { all[i.url] = true })
              setApprovalChanges(prev => ({ ...prev, [job.id]: all }))
            }}>Select All</Button>
            <Button size="small" onClick={() => {
              const none = {}; items.forEach(i => { none[i.url] = false })
              setApprovalChanges(prev => ({ ...prev, [job.id]: none }))
            }}>Deselect All</Button>
            <Button type="primary" size="small" icon={<CheckOutlined />}
              onClick={() => submitApprovals(job.id)}>
              Approve & Continue
            </Button>
          </Space>
        </div>
        <Table
          dataSource={items} columns={columns} rowKey="url" size="small"
          pagination={{ pageSize: 20, showSizeChanger: true }}
          scroll={{ y: 400 }}
        />
      </div>
    )
  }

  const STAGE_COLORS = { discovered: 'default', fetched: 'blue', irrelevant: 'orange', relevant: 'green', scraped: 'purple' }
  const STAGE_LABELS = { discovered: 'Discovered', fetched: 'Fetched', irrelevant: 'Irrelevant', relevant: 'Relevant', scraped: 'Scraped' }

  const renderExplorer = (job) => {
    if (!showExplorer[job.id]) return null
    const data = explorerData[job.id] || { items: [], total: 0, page: 1, per_page: 15, stage_counts: {} }
    const loading = explorerLoading[job.id]
    const f = explorerFilter[job.id] || {}
    const expanded = explorerExpanded[job.id] || new Set()
    const counts = data.stage_counts || {}

    const updateFilter = (patch) => {
      const newF = { ...f, ...patch }
      setExplorerFilter(prev => ({ ...prev, [job.id]: newF }))
      fetchExplorer(job.id, 1, newF)
    }

    const columns = [
      {
        title: 'Stage', dataIndex: 'stage', width: 95, align: 'center',
        render: v => <Tag color={STAGE_COLORS[v] || 'default'} size="small">{STAGE_LABELS[v] || v}</Tag>,
      },
      {
        title: 'Title', dataIndex: 'title', ellipsis: true,
        render: (v, item) => (
          <a href={item.url?.replace('old.reddit.com', 'www.reddit.com')} target="_blank" rel="noreferrer"
            style={{ fontSize: 13 }}>{v}</a>
        ),
      },
      { title: 'Subreddit', dataIndex: 'subreddit', width: 130,
        render: v => <Tag size="small">{v}</Tag> },
      { title: 'Score', dataIndex: 'score', width: 70, align: 'right' },
      { title: 'Comments', dataIndex: 'num_comments', width: 90, align: 'right' },
      {
        title: 'Relevance', width: 80, align: 'right',
        render: (_, item) => item.relevance_score != null
          ? <Text type={item.relevance_score >= 0.5 ? 'success' : 'secondary'}>{item.relevance_score.toFixed(2)}</Text>
          : <Text type="secondary">—</Text>
      },
    ]

    // Stage filter options with counts
    const stageOptions = [
      { value: 'all', label: `All (${Object.values(counts).reduce((a, b) => a + b, 0)})` },
      ...Object.entries(STAGE_LABELS).map(([k, label]) => ({
        value: k, label: `${label} (${counts[k] || 0})`,
      })),
    ]

    return (
      <div style={{ marginTop: 12 }}>
        <Card size="small" style={{ background: '#fafbfc' }}
          title={<Text style={{ fontSize: 13 }}><SearchOutlined /> Data Explorer — {data.total} items</Text>}
        >
          <Space size={8} style={{ marginBottom: 10 }} wrap>
            <Select size="small" style={{ width: 160 }} value={f.stage || 'all'}
              onChange={v => updateFilter({ stage: v })}
              options={stageOptions}
            />
            <Select size="small" style={{ width: 130 }} value={f.sort_by || 'score'}
              onChange={v => updateFilter({ sort_by: v })}
              options={[
                { value: 'score', label: 'Sort: Score' },
                { value: 'num_comments', label: 'Sort: Comments' },
                { value: 'title', label: 'Sort: Title' },
                { value: 'subreddit', label: 'Sort: Subreddit' },
                { value: 'stage', label: 'Sort: Stage' },
              ]}
            />
            <Button size="small"
              onClick={() => updateFilter({ sort_dir: (f.sort_dir || 'desc') === 'desc' ? 'asc' : 'desc' })}
            >
              {(f.sort_dir || 'desc') === 'desc' ? '↓ Desc' : '↑ Asc'}
            </Button>
            <Input.Search size="small" placeholder="Search title / body / subreddit..." style={{ width: 260 }}
              allowClear
              onSearch={v => updateFilter({ q: v })}
            />
          </Space>
          <Table
            dataSource={data.items} columns={columns} rowKey="url" size="small"
            loading={loading}
            pagination={{
              current: data.page, pageSize: data.per_page, total: data.total,
              showSizeChanger: false, showTotal: (tot, range) => `${range[0]}-${range[1]} of ${tot}`,
              onChange: (p) => fetchExplorer(job.id, p),
            }}
            expandable={{
              expandedRowKeys: [...expanded],
              onExpand: (expanded_flag, record) => {
                setExplorerExpanded(prev => {
                  const s = new Set(prev[job.id] || [])
                  if (expanded_flag) s.add(record.url); else s.delete(record.url)
                  return { ...prev, [job.id]: s }
                })
              },
              expandedRowRender: (item) => (
                <div style={{ padding: '4px 0' }}>
                  {item.relevance_reason && (
                    <div style={{ marginBottom: 6, fontSize: 12 }}>
                      <Text type="secondary">Filter reason: </Text>
                      <Text italic>{item.relevance_reason}</Text>
                    </div>
                  )}
                  {item.body ? (
                    <>
                      <Text strong style={{ fontSize: 12 }}>Post body:</Text>
                      <div style={{
                        background: '#fff', border: '1px solid #e8e8e8', borderRadius: 4,
                        padding: '8px 12px', marginTop: 4, marginBottom: 8,
                        maxHeight: 300, overflowY: 'auto', whiteSpace: 'pre-wrap',
                        fontSize: 13, lineHeight: 1.5,
                      }}>
                        {item.body}
                      </div>
                    </>
                  ) : (
                    <Text type="secondary" italic>No body content fetched yet</Text>
                  )}
                  {item.top_comments?.length > 0 && (
                    <>
                      <Text strong style={{ fontSize: 12, marginTop: 8, display: 'block' }}>
                        Top comments ({item.top_comments.length}):
                      </Text>
                      {item.top_comments.map((c, i) => (
                        <div key={i} style={{
                          background: '#f6f8fa', border: '1px solid #e8e8e8', borderRadius: 4,
                          padding: '6px 10px', marginTop: 4, fontSize: 12,
                          lineHeight: 1.4, whiteSpace: 'pre-wrap',
                        }}>
                          {c}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              ),
            }}
          />
        </Card>
      </div>
    )
  }

  return (
    <div>
      {!singleJobMode && (
        <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text strong>Scrape Jobs</Text>
          <Button size="small" icon={<ReloadOutlined />} onClick={loadJobs}>Refresh</Button>
        </div>
      )}

      {jobs.length === 0 ? (
        <Alert message={singleJobMode ? "No dataset selected." : "No jobs yet. Create one in the Datasets tab."} type="info" showIcon />
      ) : (
        <Collapse
          {...(singleJobMode
            ? { activeKey: [jobs[0].id], bordered: false }
            : { accordion: true }
          )}
        >
          {jobs.map(job => {
            const cfg = job.config || {}
            const sources = [
              ...(cfg.subreddits || []).filter(Boolean).map(s => `r/${s}`),
              ...(cfg.search_queries || []).filter(Boolean),
            ]
            return (
            <Panel
              key={job.id}
              header={
                <Space size={6} wrap>
                  <Badge status={
                    job.status === 'done' ? 'success' : job.status === 'failed' ? 'error' :
                    job.status.includes('ing') ? 'processing' : 'default'
                  } />
                  <Text code>{job.id.slice(0, 8)}</Text>
                  <Tag color={STATUS_COLORS[job.status] || 'default'}>{STATUS_LABELS[job.status] || job.status}</Tag>
                  <Text type="secondary">
                    D:{job.total_discovered} → F:{job.total_fetched || 0} → R:{job.total_relevant} → S:{job.total_scraped}
                  </Text>
                  {sources.length > 0 && (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      [{sources.slice(0, 3).join(', ')}{sources.length > 3 ? ` +${sources.length - 3}` : ''}]
                    </Text>
                  )}
                  {job.error_message && <Tag color="red">{job.error_message.slice(0, 40)}</Tag>}
                </Space>
              }
            >
              {renderPhaseSteps(job)}

              {/* Phase guidance */}
              {PHASE_GUIDANCE[job.status] && (
                <Alert
                  type={PHASE_GUIDANCE[job.status].type}
                  message={PHASE_GUIDANCE[job.status].msg}
                  showIcon icon={<InfoCircleOutlined />}
                  style={{ marginBottom: 12 }}
                  banner
                />
              )}

              {/* ====== Phase-specific content panels ====== */}
              {(() => {
                const view = getPhaseView(job)
                const currentPhaseIdx = phaseIndex(job.phase)
                const viewIdx = PHASE_STEPS.indexOf(view)
                const canRewind = viewIdx < currentPhaseIdx || (viewIdx === currentPhaseIdx && job.status === 'done')

                return (
                  <>
                    {/* Rewind banner — shown when viewing a past phase */}
                    {canRewind && (
                      <Alert
                        type="warning"
                        style={{ marginBottom: 12 }}
                        message={
                          <Space>
                            <span>Viewing <Text strong>{view}</Text> phase (already completed).</span>
                            <Popconfirm
                              title={`Rewind to "${view}"?`}
                              description="This will discard data from steps after this phase."
                              onConfirm={() => handleRewind(job, view)}
                              okText="Rewind"
                              okButtonProps={{ danger: true }}
                            >
                              <Button size="small" danger type="link" style={{ padding: 0 }}>Rewind to here</Button>
                            </Popconfirm>
                          </Space>
                        }
                        banner
                      />
                    )}

                    {/* === DISCOVER view === */}
                    {view === 'discover' && (
                      <>
                        {sources.length > 0 && (
                          <div style={{ marginBottom: 8 }}>
                            <Text type="secondary" style={{ fontSize: 12 }}>Sources: </Text>
                            <Space size={4} wrap>
                              {(cfg.subreddits || []).filter(Boolean).map(s => <Tag key={s} size="small">r/{s}</Tag>)}
                              {(cfg.search_queries || []).filter(Boolean).map(q => <Tag key={q} color="blue" size="small">{q}</Tag>)}
                            </Space>
                            {job.created_at && (
                              <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
                                Created: {job.created_at.split('T')[0]}
                              </Text>
                            )}
                            <Button size="small" type="link" icon={<LinkOutlined />} style={{ marginLeft: 8, fontSize: 12 }}
                              onClick={() => {
                                const subs = (cfg.subreddits || []).filter(Boolean)
                                const queries = (cfg.search_queries || []).filter(Boolean)
                                const isCartesian = cfg.cartesian_mode
                                const searchSort = getJobSetting(job.id, 'cfg_search_sort', cfg.search_sort || 'relevance')
                                const searchTime = getJobSetting(job.id, 'cfg_search_time_filter', cfg.search_time_filter || 'year')
                                const listSort = getJobSetting(job.id, 'cfg_sort', cfg.sort || 'new')
                                const listTime = getJobSetting(job.id, 'cfg_time_filter', cfg.time_filter || 'all')
                                const links = []
                                if (isCartesian && subs.length && queries.length) {
                                  for (const sub of subs) {
                                    for (const q of queries) {
                                      let url = `https://old.reddit.com/r/${sub}/search?q=${encodeURIComponent(q)}&restrict_sr=on&sort=${searchSort}`
                                      if (searchTime && searchTime !== 'all') url += `&t=${searchTime}`
                                      links.push({ label: `r/${sub} → "${q}"`, url, type: 'search' })
                                    }
                                  }
                                } else {
                                  for (const sub of subs) {
                                    let url = `https://old.reddit.com/r/${sub}/${listSort}`
                                    if (listSort === 'top' && listTime) url += `?t=${listTime}`
                                    links.push({ label: `r/${sub} (listing: ${listSort})`, url, type: 'listing' })
                                  }
                                  for (const q of queries) {
                                    let url = `https://old.reddit.com/search?q=${encodeURIComponent(q)}&sort=${searchSort}`
                                    if (searchTime && searchTime !== 'all') url += `&t=${searchTime}`
                                    links.push({ label: `Search: "${q}"`, url, type: 'search' })
                                  }
                                }
                                // Also add plain subreddit browse links
                                for (const sub of subs) {
                                  links.push({ label: `r/${sub} (browse)`, url: `https://www.reddit.com/r/${sub}/`, type: 'browse' })
                                }
                                Modal.info({
                                  title: 'Reddit Search Links',
                                  width: 650,
                                  content: (
                                    <div>
                                      <Paragraph type="secondary" style={{ fontSize: 12 }}>
                                        These are the exact URLs the scraper queries. Click to verify results in your browser.
                                        If Reddit shows few results, the scraper will also find few results.
                                      </Paragraph>
                                      <div style={{ maxHeight: 400, overflow: 'auto' }}>
                                        {links.map((link, i) => (
                                          <div key={i} style={{ marginBottom: 8, padding: '6px 8px', background: '#fafafa', borderRadius: 4 }}>
                                            <Tag color={link.type === 'search' ? 'blue' : link.type === 'browse' ? 'green' : 'orange'} style={{ fontSize: 10 }}>
                                              {link.type}
                                            </Tag>
                                            <Text strong style={{ fontSize: 12 }}>{link.label}</Text>
                                            <br />
                                            <a href={link.url} target="_blank" rel="noopener noreferrer"
                                              style={{ fontSize: 11, wordBreak: 'break-all' }}>{link.url}</a>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ),
                                })
                              }}>
                              Search Links
                            </Button>
                          </div>
                        )}
                        {/* Editable discover settings */}
                        {!['pending', 'discovering'].includes(job.status) && (
                          <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                            title={<Text style={{ fontSize: 13 }}>Discovery Settings</Text>}
                            extra={
                              <Button size="small" type="primary"
                                onClick={async () => {
                                  const settings = {}
                                  const mpps = getJobSetting(job.id, 'cfg_max_posts_per_search', cfg.max_posts_per_search ?? 0)
                                  const stf = getJobSetting(job.id, 'cfg_search_time_filter', cfg.search_time_filter || 'year')
                                  const ss = getJobSetting(job.id, 'cfg_search_sort', cfg.search_sort || 'relevance')
                                  const srt = getJobSetting(job.id, 'cfg_sort', cfg.sort || 'new')
                                  const mp = getJobSetting(job.id, 'cfg_max_pages', cfg.max_pages ?? 40)
                                  const ms = getJobSetting(job.id, 'cfg_min_score', cfg.min_score ?? 0)
                                  const mc = getJobSetting(job.id, 'cfg_min_comments', cfg.min_comments ?? 0)
                                  const tf = getJobSetting(job.id, 'cfg_time_filter', cfg.time_filter || 'all')
                                  const df = getJobSetting(job.id, 'cfg_date_from', cfg.date_from || '')
                                  const dt = getJobSetting(job.id, 'cfg_date_to', cfg.date_to || '')
                                  if (mpps !== (cfg.max_posts_per_search ?? 0)) settings.max_posts_per_search = mpps
                                  if (stf !== (cfg.search_time_filter || 'year')) settings.search_time_filter = stf
                                  if (ss !== (cfg.search_sort || 'relevance')) settings.search_sort = ss
                                  if (srt !== (cfg.sort || 'new')) settings.sort = srt
                                  if (mp !== (cfg.max_pages ?? 40)) settings.max_pages = mp
                                  if (ms !== (cfg.min_score ?? 0)) settings.min_score = ms
                                  if (mc !== (cfg.min_comments ?? 0)) settings.min_comments = mc
                                  if (tf !== (cfg.time_filter || 'all')) settings.time_filter = tf
                                  if (df !== (cfg.date_from || '')) settings.date_from = df
                                  if (dt !== (cfg.date_to || '')) settings.date_to = dt
                                  if (Object.keys(settings).length === 0) { message.info('No changes to save'); return }
                                  try {
                                    const newCfg = { ...cfg, ...settings }
                                    await api.patch(`/jobs/${job.id}/meta`, { config: newCfg })
                                    message.success('Discovery settings saved')
                                    setTimeout(loadJobs, 500)
                                  } catch (err) { message.error('Failed to save settings') }
                                }}>
                                Save Settings
                              </Button>
                            }
                          >
                            <Space size={16} wrap>
                              <span>
                                <Tooltip title="Maximum posts to discover PER source/query. 0 = no per-source cap (limited only by Max pages). Reddit's search index is incomplete and often stops returning results after 4-10 pages regardless. Posts filtered by score/date don't count toward this cap. Duplicates across sources are deduped. Default: 0 (unlimited).">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Max posts/query ⓘ: </Text>
                                </Tooltip>
                                <InputNumber size="small" min={0} max={10000} step={100} style={{ width: 80 }}
                                  value={getJobSetting(job.id, 'cfg_max_posts_per_search', cfg.max_posts_per_search ?? 0)}
                                  onChange={v => updateJobSetting(job.id, 'cfg_max_posts_per_search', v || 0)}
                                />
                              </span>
                              <span>
                                <Tooltip title="Maximum pages to paginate through per source. Reddit returns 25 posts per page. This is the absolute ceiling — if 'Max posts/query' is also set, the lower limit wins. At 40 pages = up to 1000 posts per source. IMPORTANT: This was the hidden culprit behind getting only ~120 results — the old default was 5 pages (125 posts). Default: 40.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Max pages ⓘ: </Text>
                                </Tooltip>
                                <InputNumber size="small" min={1} max={100} style={{ width: 60 }}
                                  value={getJobSetting(job.id, 'cfg_max_pages', cfg.max_pages ?? 40)}
                                  onChange={v => updateJobSetting(job.id, 'cfg_max_pages', v || 40)}
                                />
                              </span>
                              <span>
                                <Tooltip title="Reddit's server-side time filter for search queries. 'Past year' means Reddit only returns posts from the last 12 months — older posts are invisible. 'All time' searches the full index. This ONLY affects search queries, not subreddit listings. Default: Past year. IMPORTANT: This is the most common reason for getting fewer results than expected.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Search time ⓘ: </Text>
                                </Tooltip>
                                <Select size="small" style={{ width: 95 }}
                                  value={getJobSetting(job.id, 'cfg_search_time_filter', cfg.search_time_filter || 'year')}
                                  onChange={v => updateJobSetting(job.id, 'cfg_search_time_filter', v)}
                                  options={[
                                    { value: 'all', label: 'All time' },
                                    { value: 'year', label: 'Past year' },
                                    { value: 'month', label: 'Past month' },
                                    { value: 'week', label: 'Past week' },
                                    { value: 'day', label: 'Past day' },
                                  ]}
                                />
                              </span>
                              <span>
                                <Tooltip title="How Reddit ranks search results. 'Relevance' = Reddit's algorithm (typically returns fewer pages, often only 4-6). 'New' = most recent first (usually returns MORE results — try this if you're getting fewer results than expected). 'Top' = highest score. 'Comments' = most commented. Default: Relevance.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Search sort ⓘ: </Text>
                                </Tooltip>
                                <Select size="small" style={{ width: 110 }}
                                  value={getJobSetting(job.id, 'cfg_search_sort', cfg.search_sort || 'relevance')}
                                  onChange={v => updateJobSetting(job.id, 'cfg_search_sort', v)}
                                  options={[
                                    { value: 'relevance', label: 'Relevance' },
                                    { value: 'new', label: 'New' },
                                    { value: 'top', label: 'Top' },
                                    { value: 'comments', label: 'Comments' },
                                  ]}
                                />
                              </span>
                              <span>
                                <Tooltip title="Sort order for subreddit listings (NOT search queries). 'New' = most recent (best for completeness). 'Hot' = Reddit's trending algorithm (biases toward recent popular posts). 'Top' = highest score (biases toward viral posts). 'Rising' = gaining upvotes. WARNING: 'Hot' and 'Top' can introduce significant recency/popularity bias into your dataset. Default: New.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Listing sort ⓘ: </Text>
                                </Tooltip>
                                <Select size="small" style={{ width: 90 }}
                                  value={getJobSetting(job.id, 'cfg_sort', cfg.sort || 'new')}
                                  onChange={v => updateJobSetting(job.id, 'cfg_sort', v)}
                                  options={[
                                    { value: 'new', label: 'New' },
                                    { value: 'hot', label: 'Hot' },
                                    { value: 'top', label: 'Top' },
                                    { value: 'rising', label: 'Rising' },
                                  ]}
                                />
                              </span>
                              <span>
                                <Tooltip title="When Listing sort is 'Top', this controls the time window for subreddit listings. 'All' = all-time top posts. 'Year' = top posts from the past year, etc. Has no effect for other sort modes. Default: All.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Listing time ⓘ: </Text>
                                </Tooltip>
                                <Select size="small" style={{ width: 85 }}
                                  value={getJobSetting(job.id, 'cfg_time_filter', cfg.time_filter || 'all')}
                                  onChange={v => updateJobSetting(job.id, 'cfg_time_filter', v)}
                                  options={[
                                    { value: 'all', label: 'All' },
                                    { value: 'year', label: 'Year' },
                                    { value: 'month', label: 'Month' },
                                    { value: 'week', label: 'Week' },
                                    { value: 'day', label: 'Day' },
                                  ]}
                                />
                              </span>
                            </Space>
                            <Space size={16} wrap style={{ marginTop: 8 }}>
                              <span>
                                <Tooltip title="Minimum upvote score a post must have to be included in discovery results. Posts below this score are silently skipped. WARNING: Setting this > 0 introduces popularity bias — you will miss low-engagement but potentially relevant threads. For unbiased sampling, keep at 0. Default: 0.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Min score ⓘ: </Text>
                                </Tooltip>
                                <InputNumber size="small" min={0} max={10000} style={{ width: 70 }}
                                  value={getJobSetting(job.id, 'cfg_min_score', cfg.min_score ?? 0)}
                                  onChange={v => updateJobSetting(job.id, 'cfg_min_score', v || 0)}
                                />
                              </span>
                              <span>
                                <Tooltip title="Minimum number of comments a post must have to be included. Posts with fewer comments are silently skipped. WARNING: Setting this > 0 biases toward controversial/popular threads and excludes quieter discussions that may contain valuable sentiment. Default: 0.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Min comments ⓘ: </Text>
                                </Tooltip>
                                <InputNumber size="small" min={0} max={1000} style={{ width: 65 }}
                                  value={getJobSetting(job.id, 'cfg_min_comments', cfg.min_comments ?? 0)}
                                  onChange={v => updateJobSetting(job.id, 'cfg_min_comments', v || 0)}
                                />
                              </span>
                              <span>
                                <Tooltip title="Client-side date filter (FROM). Posts with a creation date BEFORE this are silently skipped during discovery. Applied AFTER download, so Reddit may still paginate through old posts that get discarded. Use ISO format (YYYY-MM-DD). Leave empty for no lower bound. Default: empty.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Date from ⓘ: </Text>
                                </Tooltip>
                                <Input size="small" placeholder="YYYY-MM-DD" style={{ width: 110 }}
                                  value={getJobSetting(job.id, 'cfg_date_from', cfg.date_from || '')}
                                  onChange={e => updateJobSetting(job.id, 'cfg_date_from', e.target.value)}
                                />
                              </span>
                              <span>
                                <Tooltip title="Client-side date filter (TO). Posts with a creation date AFTER this are silently skipped during discovery. Applied AFTER download. Use ISO format (YYYY-MM-DD). Leave empty for no upper bound. Default: empty.">
                                  <Text type="secondary" style={{ fontSize: 12 }}>Date to ⓘ: </Text>
                                </Tooltip>
                                <Input size="small" placeholder="YYYY-MM-DD" style={{ width: 110 }}
                                  value={getJobSetting(job.id, 'cfg_date_to', cfg.date_to || '')}
                                  onChange={e => updateJobSetting(job.id, 'cfg_date_to', e.target.value)}
                                />
                              </span>
                            </Space>
                            <Paragraph type="secondary" style={{ fontSize: 11, marginTop: 8, marginBottom: 0 }}>
                              Change settings, save, then click <Text strong style={{ fontSize: 11 }}>Re-discover</Text> to re-scan
                              all sources with the new settings. Existing discovered URLs are preserved (deduped).
                            </Paragraph>
                          </Card>
                        )}
                        <div style={{ marginBottom: 8 }}>
                          <Text>Discovered: <Text strong>{job.total_discovered}</Text>
                            {job.total_sources > 0 && (
                              <Text type="secondary"> ({job.sources_completed}/{job.total_sources} sources)</Text>
                            )}
                          </Text>
                          {['discovering'].includes(job.status) && job.total_sources > 0 && (
                            <Progress
                              percent={Math.round((job.sources_completed / job.total_sources) * 100)}
                              size="small"
                              style={{ maxWidth: 400, marginTop: 4 }}
                              format={() => `${job.sources_completed}/${job.total_sources} sources · ${job.total_discovered} posts`}
                            />
                          )}
                        </div>
                      </>
                    )}

                    {/* === FETCH view === */}
                    {view === 'fetch' && (
                      <div style={{ marginBottom: 8 }}>
                        <Space split={<Divider type="vertical" />}>
                          <Text>Discovered: <Text strong>{job.total_discovered}</Text></Text>
                          <Text>Fetched: <Text strong>{job.total_fetched || 0}</Text>
                            {job.total_discovered > 0 && <Text type="secondary"> / {job.total_discovered}</Text>}
                          </Text>
                        </Space>
                      </div>
                    )}

                    {/* === FILTER view === */}
                    {view === 'filter' && (
                      <>
                        {/* Skip filter shortcut — prominent at top */}
                        {(s === 'previewed' || s === 'fetched') && (
                          <Alert
                            type="info"
                            style={{ marginBottom: 12 }}
                            message={
                              <Space>
                                <span>Don't need filtering? Include all {job.total_fetched || job.total_discovered} posts directly.</span>
                                <Button size="small" type="primary" icon={<ThunderboltOutlined />}
                                  onClick={() => handleSkipFilter(job.id)}>
                                  Skip Filter
                                </Button>
                              </Space>
                            }
                            banner
                          />
                        )}
                        {/* Topic / aspect editor */}
                        {(() => {
                          const proj = projects?.find(p => p.id === job.project_id)
                          const currentTopics = editingTopics[job.id] || cfg.filter_topics || proj?.aspect_categories || []
                          const ensureEditing = () => {
                            if (!editingTopics[job.id]) setEditingTopics(prev => ({ ...prev, [job.id]: [...currentTopics] }))
                          }
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                            title={<Text style={{ fontSize: 13 }}>Filter Topics / Aspects</Text>}
                            extra={<Button size="small" type="primary" onClick={() => handleSaveTopics(job.id)}>Save Topics</Button>}
                          >
                            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                              These topics guide the LLM when deciding which threads are relevant. Edit before running the filter.
                            </Paragraph>
                            <Space size={4} wrap style={{ marginBottom: 8 }}>
                              {currentTopics.map(t => (
                                <Tag key={t} closable onClose={() => {
                                  ensureEditing()
                                  setEditingTopics(prev => ({ ...prev, [job.id]: (prev[job.id] || currentTopics).filter(x => x !== t) }))
                                }}>
                                  {t}
                                </Tag>
                              ))}
                            </Space>
                            <Input
                              size="small" placeholder="Add topic and press Enter..." style={{ width: 250 }}
                              value={topicInput[job.id] || ''}
                              onChange={e => setTopicInput(prev => ({ ...prev, [job.id]: e.target.value }))}
                              onPressEnter={() => {
                                const val = (topicInput[job.id] || '').trim()
                                if (!val) return
                                ensureEditing()
                                setEditingTopics(prev => {
                                  const list = prev[job.id] || [...currentTopics]
                                  return { ...prev, [job.id]: list.includes(val) ? list : [...list, val] }
                                })
                                setTopicInput(prev => ({ ...prev, [job.id]: '' }))
                              }}
                            />
                          </Card>
                          )
                        })()}

                        {/* Filter Settings */}
                        {(() => {
                          const currentPrompt = editingFilterPrompt[job.id] !== undefined
                            ? editingFilterPrompt[job.id]
                            : (cfg.filter_prompt || '')
                          const filterMode = getJobSetting(job.id, 'filter_mode', 'llm')
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}
                            title={<Text style={{ fontSize: 13 }}>Filter Settings</Text>}
                            extra={<Button size="small" type="primary" onClick={() => handleSaveFilterPrompt(job.id)}>Save</Button>}
                          >
                            <Space direction="vertical" style={{ width: '100%' }} size={8}>
                              <Space size={12} wrap>
                                <span>
                                  <Tooltip title="How threads are evaluated for relevance. 'LLM' = sends thread text to the language model with your topics/prompt — most accurate but costs API tokens and is slower. 'Keyword' = matches comma-separated regex patterns against thread text — fast, free, but less nuanced. 'Combined' = thread must pass BOTH keyword match AND LLM threshold — most restrictive. Default: LLM.">
                                    <Text type="secondary" style={{ fontSize: 12 }}>Mode ⓘ: </Text>
                                  </Tooltip>
                                  <Select size="small" style={{ width: 130 }}
                                    value={filterMode}
                                    onChange={v => updateJobSetting(job.id, 'filter_mode', v)}
                                    options={[
                                      { value: 'llm', label: 'LLM' },
                                      { value: 'keyword', label: 'Keyword' },
                                      { value: 'combined', label: 'Combined' },
                                    ]}
                                  />
                                </span>
                                <span>
                                  <Tooltip title="LLM relevance score cutoff (0.0–1.0). The LLM scores each thread's relevance to your topics. Threads scoring BELOW this threshold are excluded. 0.5 = moderate strictness. Lower values (0.2-0.3) keep more threads. Higher values (0.7-0.8) keep only clearly relevant ones. Also used during the Combine phase to decide which threads make it into the final database. Default: 0.5.">
                                    <Text type="secondary" style={{ fontSize: 12 }}>Threshold ⓘ: </Text>
                                  </Tooltip>
                                  <InputNumber size="small" min={0} max={1} step={0.05} style={{ width: 70 }}
                                    value={getJobSetting(job.id, 'relevance_threshold', 0.5)}
                                    onChange={v => updateJobSetting(job.id, 'relevance_threshold', v ?? 0.5)}
                                  />
                                </span>
                              </Space>
                              {(filterMode === 'keyword' || filterMode === 'combined') && (
                                <div>
                                  <Tooltip title="Comma-separated keywords or regex patterns. A thread matches if ANY keyword appears in its full text (title + body + comments). Uses Python regex syntax — e.g. 'credit.?card' matches 'credit card' and 'creditcard'. Case-insensitive. In Combined mode, keyword match is required IN ADDITION to passing the LLM threshold.">
                                    <Text type="secondary" style={{ fontSize: 12 }}>Filter Keywords ⓘ (comma-separated): </Text>
                                  </Tooltip>
                                  <Input size="small"
                                    placeholder="e.g. pricing, customer service, competitor"
                                    value={getJobSetting(job.id, 'filter_keywords_str', (cfg.filter_keywords || []).join(', '))}
                                    onChange={e => updateJobSetting(job.id, 'filter_keywords_str', e.target.value)}
                                    onBlur={e => {
                                      const kws = e.target.value.split(',').map(s => s.trim()).filter(Boolean)
                                      updateJobSetting(job.id, 'filter_keywords', kws)
                                    }}
                                  />
                                </div>
                              )}
                              {(filterMode === 'llm' || filterMode === 'combined') && (
                                <div>
                                  <Tooltip title="Optional custom instructions for the LLM when scoring thread relevance. If blank, the LLM uses the Filter Topics/Aspects above as its guide. If provided, this prompt is appended to the system instructions. Example: 'Focus on customer complaints about mobile app crashes, ignore general discussion about banking.' The LLM sees each thread's title, body snippet, and top comments.">
                                    <Text type="secondary" style={{ fontSize: 12 }}>LLM Prompt ⓘ (optional override): </Text>
                                  </Tooltip>
                                  <Input.TextArea
                                    rows={2} size="small"
                                    placeholder="e.g. Focus on customer complaints about digital banking onboarding..."
                                    value={currentPrompt}
                                    onChange={e => setEditingFilterPrompt(prev => ({ ...prev, [job.id]: e.target.value }))}
                                  />
                                </div>
                              )}
                            </Space>
                          </Card>
                          )
                        })()}

                        {/* Filter runs history */}
                        {(() => {
                          const runs = filterRuns[job.id]?.runs || []
                          const active = runs.find(r => r.is_active)
                          const archived = runs.filter(r => !r.is_active)
                          const MODE_LABELS = { llm: 'LLM', keyword: 'Keyword', combined: 'Combined', skip: 'Skip', unknown: '?' }
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#f8f9fb' }}
                            title={<Text style={{ fontSize: 13 }}>Active Filter Run</Text>}
                            extra={
                              <Button size="small" icon={<ReloadOutlined />}
                                onClick={() => loadFilterRuns(job.id)}>
                                Load History
                              </Button>
                            }
                          >
                            {active ? (
                              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                                <Space size={16} wrap>
                                  <span><Text type="secondary" style={{ fontSize: 12 }}>Mode: </Text><Tag size="small">{MODE_LABELS[active.mode] || active.mode}</Tag></span>
                                  {active.threshold != null && <span><Text type="secondary" style={{ fontSize: 12 }}>Threshold: </Text><Text strong style={{ fontSize: 12 }}>{active.threshold}</Text></span>}
                                  <span><Text type="secondary" style={{ fontSize: 12 }}>Kept: </Text><Text strong style={{ fontSize: 12 }}>{active.total_kept || 0} / {active.total_items || 0}</Text></span>
                                  {active.completed_at && <span><Text type="secondary" style={{ fontSize: 12 }}>Completed: </Text><Text style={{ fontSize: 12 }}>{active.completed_at.split('T')[0]}</Text></span>}
                                </Space>
                                {active.keywords?.length > 0 && (
                                  <div><Text type="secondary" style={{ fontSize: 12 }}>Keywords: </Text>{active.keywords.map(k => <Tag key={k} size="small" color="blue">{k}</Tag>)}</div>
                                )}
                                {active.prompt && <div><Text type="secondary" style={{ fontSize: 12 }}>Prompt: </Text><Text style={{ fontSize: 11, color: '#666' }}>{active.prompt.slice(0, 120)}...</Text></div>}
                              </Space>
                            ) : (
                              <Text type="secondary" style={{ fontSize: 12 }}>Click "Load History" to view filter run details</Text>
                            )}
                            {archived.length > 0 && (
                              <div style={{ marginTop: 8, borderTop: '1px solid #eee', paddingTop: 8 }}>
                                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Archived Runs ({archived.length}):</Text>
                                {archived.map(run => (
                                  <div key={run.run_id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                                    <Tag size="small" color="default">{run.run_id}</Tag>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {MODE_LABELS[run.mode] || '?'} · {run.total_kept || 0}/{run.total_items || 0} kept
                                      {run.threshold != null && ` · t=${run.threshold}`}
                                    </Text>
                                    <Popconfirm
                                      title="Restore this filter run?"
                                      description="The current active index will be archived first."
                                      onConfirm={() => handleSelectFilterRun(job.id, run.run_id)}
                                      okText="Restore"
                                    >
                                      <Button size="small" type="link" style={{ padding: 0, fontSize: 11 }}>Restore</Button>
                                    </Popconfirm>
                                  </div>
                                ))}
                              </div>
                            )}
                          </Card>
                          )
                        })()}

                        <div style={{ marginBottom: 8 }}>
                          <Space split={<Divider type="vertical" />}>
                            <Text>Fetched: <Text strong>{job.total_fetched || 0}</Text></Text>
                            <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                          </Space>
                        </div>

                        {renderReviewTable(job)}
                      </>
                    )}

                    {/* === SCRAPE view === */}
                    {view === 'scrape' && (
                      <>
                        {/* Pipeline tally snapshot */}
                        {job.total_discovered > 0 && (() => {
                          const t = pipelineTally[job.id]
                          return (
                          <Card size="small" style={{ marginBottom: 12, background: '#f6f8fa' }}
                            title={<Text style={{ fontSize: 13 }}>Pipeline Tally</Text>}
                            extra={
                              <Button size="small" icon={<ReloadOutlined />}
                                loading={!!tallyLoading[job.id]}
                                onClick={() => loadPipelineTally(job.id)}>
                                {t ? 'Refresh Snapshot' : 'Calculate Snapshot'}
                              </Button>
                            }
                          >
                            {t ? (
                              <div style={{ fontSize: 13 }}>
                                <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 6 }}>
                                  <span><Text type="secondary">Discovered: </Text><Text strong>{t.total_discovered}</Text>
                                    {t.not_yet_fetched > 0 && <Text type="warning" style={{ fontSize: 12 }}> ({t.not_yet_fetched} not yet fetched)</Text>}
                                  </span>
                                </div>
                                <div style={{ paddingLeft: 16, borderLeft: '2px solid #d9d9d9', marginBottom: 6 }}>
                                  <div style={{ marginBottom: 4 }}>
                                    <Text type="secondary">Fetched: </Text><Text strong>{t.total_fetched}</Text>
                                    <Text type="secondary" style={{ fontSize: 12 }}> — </Text>
                                    <Tag color="green" size="small">{t.fetched_complete} complete</Tag>
                                    <Tag color="orange" size="small">{t.fetched_incomplete} incomplete</Tag>
                                  </div>
                                  {t.total_filtered > 0 && (
                                    <div style={{ paddingLeft: 16, borderLeft: '2px solid #e8e8e8' }}>
                                      <div style={{ marginBottom: 4 }}>
                                        <Text type="secondary">Filtered: </Text>
                                        <Tag color="green" size="small">{t.filtered_in} in</Tag>
                                        <Tag color="red" size="small">{t.filtered_out} out</Tag>
                                      </div>
                                      <div style={{ paddingLeft: 16, borderLeft: '2px solid #f0f0f0' }}>
                                        <Text type="secondary" style={{ fontSize: 12 }}>Of {t.filtered_in} kept: </Text>
                                        <Tag size="small" color="green">{t.kept_complete} complete</Tag>
                                        <Tag size="small" color="orange">{t.kept_incomplete} need scrape</Tag>
                                        {t.kept_scraped > 0 && <Tag size="small" color="purple">{t.kept_scraped} scraped</Tag>}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <Text type="secondary" style={{ fontSize: 12 }}>Click "Calculate Snapshot" to see a detailed breakdown of the pipeline state.</Text>
                            )}
                          </Card>
                          )
                        })()}

                        <div style={{ marginBottom: 8 }}>
                          <Space split={<Divider type="vertical" />}>
                            <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                            <Text>Scraped: <Text strong>{job.total_scraped}</Text></Text>
                          </Space>
                        </div>
                      </>
                    )}

                    {/* === COMBINE view === */}
                    {view === 'combine' && (
                      <div style={{ marginBottom: 8 }}>
                        <Space split={<Divider type="vertical" />}>
                          <Text>Relevant: <Text strong>{job.total_relevant}</Text></Text>
                          <Text>Scraped: <Text strong>{job.total_scraped}</Text></Text>
                        </Space>
                      </div>
                    )}
                  </>
                )
              })()}

              {renderActions(job, getPhaseView(job))}

              {/* Fork + logs row */}
              <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  size="small"
                  type={showLogs[job.id] ? 'primary' : 'default'}
                  ghost={showLogs[job.id]}
                  icon={<EyeOutlined />}
                  onClick={() => toggleLogs(job.id)}
                >
                  {showLogs[job.id] ? 'Hide Logs' : 'View Logs'}
                </Button>
                {job.total_discovered > 0 && (
                  <Button
                    size="small" icon={<BranchesOutlined />}
                    onClick={() => {
                      setShowFork(prev => ({ ...prev, [job.id]: !prev[job.id] }))
                      if (!forkTopics[job.id]) {
                        const proj = projects?.find(p => p.id === job.project_id)
                        setForkTopics(prev => ({ ...prev, [job.id]: [...(proj?.aspect_categories || [])] }))
                      }
                    }}
                  >
                    Fork Job
                  </Button>
                )}
                {job.total_discovered > 0 && (
                  <Button
                    size="small"
                    type={showExplorer[job.id] ? 'primary' : 'default'}
                    ghost={showExplorer[job.id]}
                    icon={<SearchOutlined />}
                    onClick={() => {
                      const willShow = !showExplorer[job.id]
                      setShowExplorer(prev => ({ ...prev, [job.id]: willShow }))
                      if (willShow && !explorerData[job.id]) fetchExplorer(job.id)
                    }}
                  >
                    {showExplorer[job.id] ? 'Hide Explorer' : 'Data Explorer'}
                  </Button>
                )}
              </div>

              {/* Fork panel */}
              {showFork[job.id] && (
                <Card size="small" style={{ marginTop: 8, background: '#f6f0ff', borderColor: '#d3adf7' }}
                  title={<Text style={{ fontSize: 13 }}><BranchesOutlined /> Fork — reuse {job.total_discovered} discovered threads with different topics</Text>}
                >
                  <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
                    Creates a new job that shares the same discovered threads. You can filter for different topics
                    without re-scraping content that overlaps. Already-scraped posts in the DB won't be re-downloaded.
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <Text strong style={{ fontSize: 12 }}>Topics for the fork:</Text>
                  </div>
                  <Space size={4} wrap style={{ marginBottom: 8 }}>
                    {(forkTopics[job.id] || []).map(t => (
                      <Tag key={t} closable onClose={() => removeTopic(job.id, t, forkTopics, setForkTopics)}>{t}</Tag>
                    ))}
                  </Space>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Input
                      size="small" placeholder="Add topic..." style={{ width: 200 }}
                      value={forkInput[job.id] || ''}
                      onChange={e => setForkInput(prev => ({ ...prev, [job.id]: e.target.value }))}
                      onPressEnter={() => addTopic(job.id, forkTopics, setForkTopics, forkInput, setForkInput)}
                    />
                    <Button type="primary" size="small" icon={<BranchesOutlined />} onClick={() => handleFork(job.id)}>
                      Create Fork
                    </Button>
                  </div>
                </Card>
              )}

              {renderLogViewer(job)}
              {reviewData[job.id] && renderReviewTable(job)}
              {renderExplorer(job)}
            </Panel>
            )
          })}
        </Collapse>
      )}
    </div>
  )
}

// =====================================================
// Analysis Tab
// =====================================================
const ANALYSIS_STEP_LABELS = {
  sentiment: 'Sentiment & Aspects',
  keywords: 'TF-IDF Keywords',
  topics: 'Topic Discovery',
  summarize: 'Summarization',
  pipeline: 'LLM Pipeline',
}

const ANALYSIS_TYPES = [
  { value: 'identification', label: 'Entity Identification', description: 'Identify which entities (companies) are discussed' },
  { value: 'sentiment', label: 'Sentiment Analysis', description: 'Post/comment/thread-level sentiment' },
  { value: 'entity_sentiment', label: 'Entity-Level Sentiment', description: 'Sentiment broken down by entity' },
  { value: 'pairwise_comparison', label: 'Pairwise Comparisons', description: 'Direct A vs B comparisons' },
  { value: 'dimension', label: 'Dimension Analysis', description: 'Score on strategic dimensions (e.g. Onboarding, UX)' },
  { value: 'topic_tagging', label: 'Topic Tagging', description: 'Assign topic tags to each thread' },
  { value: 'custom', label: 'Custom', description: 'Freeform analysis with custom prompt' },
]

// Output structure hints shown in the Edit Prompt modal
const OUTPUT_STRUCTURE_HINTS = {
  identification: `{
  "identification": {
    "items": [
      {
        "source_type": "thread",  // options are "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "",
        "entities": [{"name": "ABC", "role": "subject", "confidence": 0.95}],
        "topics": ["mobile banking", "fees"],
        "entity_topics": {"ABD": ["mobile banking"], "Chase": ["fees"]}
      }
    ]
  }
}`,
  sentiment: `{
  "sentiment": {
    "items": [
      {
        "source_type": "thread",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "user123",
        "label": "negative",     // positive | negative | neutral | mixed
        "score": -0.7,           // -1.0 to +1.0
        "emotions": ["frustration"],
        "tags": ["complaint"],
        "summary": "User frustrated with account fees"
      }
    ]
  }
}`,
  entity_sentiment: `{
  "entity_sentiment": {
    "items": [
      {
        "source_type": "poster",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "user123",
        "entity": "Wells Fargo",
        "sentiment": "negative",
        "score": -0.8,
        "context": "Complained about hidden fees",
        "tags": ["complaint", "fees"]
      }
    ]
  }
}`,
  pairwise_comparison: `{
  "pairwise_comparison": {
    "comparisons": [
      {
        "source_type": "poster",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "user123",
        "entity_a": "Wells Fargo",
        "entity_b": "Chase",
        "topics": ["customer_service", "dispute_resolution"],  // multi-select topic areas
        "winner": "Chase",
        "evidence": "User says Chase resolved issue faster",
        "score_delta": 0.5  // intensity 0.1-1.0 in 0.1 increments; positive = entity_a better
      }
    ]
  }
}`,
  dimension: `{
  "dimension": {
    "dimensions": [
      {
        "source_type": "thread",  // "thread" | "poster" | "comment"
        "comment_id": "",
        "author": "",
        "name": "Onboarding",
        "question": "Can Bank get customers through the door?",
        "evidence": "User described switching from WF to Chase",
        "entity_scores": {"Wells Fargo": -1, "Chase": 0.5},
        "tags": ["pain_point"]
      },
      {
        "source_type": "comment",
        "comment_id": "abc123",
        "author": "commenter1",
        "name": "Servicing",
        "question": "Can Bank keep their customers happy?",
        "evidence": "Commenter praised Huntington support",
        "entity_scores": {"Huntington": 1},
        "tags": ["strength"]
      }
    ]
  }
}`,
  topic_tagging: `{
  "topic_tagging": {
    "items": [
      {
        "source_type": "thread",  // "thread" | "poster"
        "author": "",
        "entity": "Wells Fargo",
        "tag": "mobile banking",
        "confidence": 0.9,
        "evidence": "Thread discusses WF mobile app issues"
      }
    ],
    "flagged_comments": [
      {
        "comment_id": "abc123",
        "author": "commenter1",
        "reason": "Provides detailed competitor comparison",
        "topics": ["mobile banking"],
        "entity": "Chase"
      }
    ]
  }
}`,
}

// MODEL_OPTIONS is populated from the backend at runtime via useAvailableModels hook.
// This fallback array is used only until the API responds.
const MODEL_OPTIONS_FALLBACK = [
  { value: 'gpt-5.4-mini', label: 'GPT-5.4-mini' },
]

const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'gold' }

// =====================================================
// Pipeline Results Viewer (Modal content)
// =====================================================
function PipelineResultsViewer({ data }) {
  const { threads, meta } = data
  const [expandedThread, setExpandedThread] = useState(null)
  const [typeFilter, setTypeFilter] = useState(null)
  const [statusFilter, setStatusFilter] = useState(null)  // 'ok' | 'error' | null
  const [searchText, setSearchText] = useState('')

  // Compute filtered analyses per thread, then filter threads that have matching analyses
  const filteredThreads = threads.map(t => {
    const matchedAnalyses = t.analyses.filter(a => {
      if (typeFilter && a.analysis_type !== typeFilter) return false
      if (statusFilter === 'ok' && a.error) return false
      if (statusFilter === 'error' && !a.error) return false
      return true
    })
    return { ...t, _matchedAnalyses: matchedAnalyses }
  }).filter(t => {
    // Must have at least one matching analysis (when filters are active)
    if ((typeFilter || statusFilter) && t._matchedAnalyses.length === 0) return false
    if (searchText) {
      const q = searchText.toLowerCase()
      if (!t.thread_title?.toLowerCase().includes(q) && !t.thread_url?.toLowerCase().includes(q)) return false
    }
    return true
  })

  const totalMatchedAnalyses = filteredThreads.reduce((sum, t) => sum + t._matchedAnalyses.length, 0)

  // Render a single analysis result in a readable way
  const renderResult = (analysis) => {
    const { analysis_type, result, error } = analysis
    if (error) return <Alert type="error" message={error} style={{ marginBottom: 8 }} />
    if (!result || Object.keys(result).length === 0) return <Text type="secondary">No output</Text>

    switch (analysis_type) {
      case 'sentiment': return <SentimentResultView result={result} />
      case 'identification': return <IdentificationResultView result={result} />
      case 'entity_sentiment': return <EntitySentimentResultView result={result} />
      case 'pairwise_comparison': return <PairwiseResultView result={result} />
      case 'dimension': return <DimensionResultView result={result} />
      case 'topic_tagging': return <TopicTaggingResultView result={result} />
      default: return (
        <pre style={{ fontSize: 11, maxHeight: 250, overflow: 'auto', background: '#fafafa', padding: 8, borderRadius: 4, margin: 0 }}>
          {JSON.stringify(result, null, 2)}
        </pre>
      )
    }
  }

  return (
    <div>
      {/* Meta-analysis summary */}
      <Card size="small" style={{ marginBottom: 16, background: '#f6ffed', borderColor: '#b7eb8f' }}>
        <Space size={24} wrap>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Threads</Text>
            <div><Text strong style={{ fontSize: 20 }}>{meta.total_threads}</Text></div>
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Results</Text>
            <div>
              <Text strong style={{ fontSize: 20, color: '#52c41a' }}>{meta.total_ok}</Text>
              {meta.total_errors > 0 && <Text type="danger" style={{ fontSize: 14, marginLeft: 4 }}>+{meta.total_errors} errors</Text>}
            </div>
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Avg Sentiment</Text>
            <div>
              <Text strong style={{ fontSize: 20, color: meta.avg_sentiment_score >= 0 ? '#52c41a' : '#ff4d4f' }}>
                {meta.avg_sentiment_score > 0 ? '+' : ''}{meta.avg_sentiment_score}
              </Text>
            </div>
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 11 }}>Sentiment Distribution</Text>
            <div>
              {Object.entries(meta.sentiment_distribution || {}).map(([label, cnt]) => (
                <Tag key={label} color={SENTIMENT_COLORS[label] || 'default'} style={{ marginBottom: 2 }}>
                  {label}: {cnt}
                </Tag>
              ))}
            </div>
          </div>
        </Space>

        {/* By analysis type */}
        <Divider style={{ margin: '8px 0' }} />
        <Space size={16} wrap>
          {Object.entries(meta.type_counts || {}).map(([type, counts]) => (
            <Tag key={type} color="blue" style={{ cursor: 'pointer' }}
              onClick={() => setTypeFilter(typeFilter === type ? null : type)}>
              {ANALYSIS_TYPES.find(t => t.value === type)?.label || type}: {counts.ok}
              {counts.error > 0 && <Text type="danger"> +{counts.error}err</Text>}
            </Tag>
          ))}
        </Space>

        {/* Top entities & topics */}
        {(meta.top_entities?.length > 0 || meta.top_topics?.length > 0) && (
          <>
            <Divider style={{ margin: '8px 0' }} />
            <Space size={24} wrap align="start">
              {meta.top_entities?.length > 0 && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11 }}>Top Entities</Text>
                  <div style={{ marginTop: 4 }}>
                    {meta.top_entities.slice(0, 10).map(e => (
                      <Tag key={e.name} style={{ marginBottom: 2 }}>
                        {e.name} <Text type="secondary">({e.count})</Text>
                        {e.avg_score !== 0 && (
                          <Text style={{ color: e.avg_score >= 0 ? '#52c41a' : '#ff4d4f', marginLeft: 4, fontSize: 11 }}>
                            {e.avg_score > 0 ? '+' : ''}{e.avg_score}
                          </Text>
                        )}
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
              {meta.top_topics?.length > 0 && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11 }}>Top Topics</Text>
                  <div style={{ marginTop: 4 }}>
                    {meta.top_topics.slice(0, 10).map(t => (
                      <Tag key={t.tag} color="purple" style={{ marginBottom: 2 }}>
                        {t.tag} <Text type="secondary">({t.count})</Text>
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
              {meta.dimension_summary?.length > 0 && (
                <div>
                  <Text type="secondary" style={{ fontSize: 11 }}>Dimensions (avg)</Text>
                  <div style={{ marginTop: 4 }}>
                    {meta.dimension_summary.map(d => (
                      <Tag key={d.name} color="cyan" style={{ marginBottom: 2 }}>
                        {d.name}: {d.avg_score}/5 <Text type="secondary">({d.count})</Text>
                      </Tag>
                    ))}
                  </div>
                </div>
              )}
            </Space>
          </>
        )}
      </Card>

      {/* Filters */}
      <Space style={{ marginBottom: 12 }} wrap>
        <Input size="small" prefix={<SearchOutlined />} placeholder="Search threads..."
          value={searchText} onChange={e => setSearchText(e.target.value)} style={{ width: 250 }} allowClear />
        <Select size="small" style={{ width: 200 }} placeholder="Filter by type" allowClear
          value={typeFilter} onChange={v => setTypeFilter(v || null)}
          options={Object.entries(meta.type_counts || {}).map(([type, counts]) => ({
            value: type,
            label: `${ANALYSIS_TYPES.find(t => t.value === type)?.label || type} (${counts.ok + counts.error})`,
          }))}
        />
        <Select size="small" style={{ width: 120 }} placeholder="Status" allowClear
          value={statusFilter} onChange={v => setStatusFilter(v || null)}
          options={[
            { value: 'ok', label: 'OK only' },
            { value: 'error', label: 'Errors only' },
          ]}
        />
        {(typeFilter || statusFilter) && (
          <Button size="small" type="link" onClick={() => { setTypeFilter(null); setStatusFilter(null) }}>Clear filters</Button>
        )}
        <Text type="secondary" style={{ fontSize: 12 }}>
          {filteredThreads.length} threads, {totalMatchedAnalyses} analyses
          {(typeFilter || statusFilter) && ` (filtered from ${threads.length} threads)`}
        </Text>
      </Space>

      {/* Thread list */}
      <Table
        dataSource={filteredThreads}
        rowKey="thread_key"
        size="small"
        pagination={{ pageSize: 20, size: 'small', showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100] }}
        expandable={{
          expandedRowKeys: expandedThread ? [expandedThread] : [],
          onExpand: (expanded, record) => setExpandedThread(expanded ? record.thread_key : null),
          expandedRowRender: record => (
            <div style={{ padding: '4px 0' }}>
              {record._matchedAnalyses.map(a => (
                <Card key={a.id} size="small" style={{ marginBottom: 8 }}
                  title={
                    <Space size={8}>
                      <Tag color="blue">{ANALYSIS_TYPES.find(t => t.value === a.analysis_type)?.label || a.analysis_type}</Tag>
                      <Text type="secondary" style={{ fontSize: 11 }}>Model: {a.model_used}</Text>
                      {a.error ? <Tag color="red">Error</Tag> : <Tag color="green">OK</Tag>}
                    </Space>
                  }
                >
                  {renderResult(a)}
                </Card>
              ))}
              {record._matchedAnalyses.length === 0 && <Text type="secondary">No matching analyses</Text>}
            </div>
          ),
        }}
        columns={[
          { title: 'Thread', dataIndex: 'thread_title', ellipsis: true,
            render: (v, r) => (
              <div>
                <a href={r.thread_url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 500 }}>
                  {v || r.thread_url || `Post #${r.raw_post_id}`}
                </a>
              </div>
            )
          },
          { title: 'Analyses', width: 80, align: 'center',
            render: (_, r) => <Text strong>{r._matchedAnalyses.length}{r._matchedAnalyses.length !== r.analysis_count ? `/${r.analysis_count}` : ''}</Text> },
          { title: 'Types', width: 300, render: (_, r) => (
            <Space size={2} wrap>
              {[...new Set(r._matchedAnalyses.map(a => a.analysis_type))].map(t => (
                <Tag key={t} color="blue" style={{ fontSize: 11 }}>
                  {ANALYSIS_TYPES.find(at => at.value === t)?.label || t}
                </Tag>
              ))}
            </Space>
          )},
          { title: 'Status', width: 80, align: 'center',
            render: (_, r) => {
              const errCnt = r._matchedAnalyses.filter(a => a.error).length
              return errCnt > 0
                ? <Text type="danger">{errCnt}/{r._matchedAnalyses.length} err</Text>
                : <Tag color="green">All OK</Tag>
            }
          },
        ]}
      />
    </div>
  )
}

// --- Typed result sub-views ---
function SentimentResultView({ result }) {
  // New schema: items array with source_type
  const items = result.items || []
  // Backward compat: old schema
  if (items.length === 0 && (result.thread_sentiment || result.post_sentiment)) {
    const ts = result.thread_sentiment || {}
    const ps = result.post_sentiment || {}
    return (
      <div>
        <Tag color={SENTIMENT_COLORS[ts.label]}>{ts.label}</Tag>
        <Text style={{ fontSize: 12 }}>score: {ts.score}</Text>
        {ts.summary && <Paragraph style={{ fontSize: 11, margin: '4px 0 0' }}>{ts.summary}</Paragraph>}
      </div>
    )
  }

  const SOURCE_TYPE_COLORS = { thread: 'geekblue', poster: 'purple', comment: 'default' }
  const threadItem = items.find(i => i.source_type === 'thread')
  const posterItem = items.find(i => i.source_type === 'poster')
  const commentItems = items.filter(i => i.source_type === 'comment')

  const renderItem = (item, showType = false) => (
    <div style={{ marginBottom: 6 }}>
      <Space size={4} wrap>
        {showType && <Tag color={SOURCE_TYPE_COLORS[item.source_type]}>{item.source_type}</Tag>}
        <Tag color={SENTIMENT_COLORS[item.label]}>{item.label}</Tag>
        <Text style={{ fontSize: 12 }}>score: {item.score}</Text>
        {item.author && <Text type="secondary" style={{ fontSize: 11 }}>by {item.author}</Text>}
        {item.comment_id && <Text code style={{ fontSize: 10 }}>{item.comment_id}</Text>}
      </Space>
      {item.tags?.length > 0 && (
        <div style={{ marginTop: 2 }}>
          {item.tags.map(t => <Tag key={t} color="orange" style={{ fontSize: 10 }}>{t}</Tag>)}
        </div>
      )}
      {item.emotions?.length > 0 && <div><Text type="secondary" style={{ fontSize: 10 }}>{item.emotions.join(', ')}</Text></div>}
      {item.summary && <Paragraph style={{ fontSize: 11, margin: '2px 0 0', maxWidth: 600 }}>{item.summary}</Paragraph>}
    </div>
  )

  return (
    <div>
      {threadItem && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Thread Overall</Text>
          {renderItem(threadItem)}
        </div>
      )}
      {posterItem && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Poster (OP)</Text>
          {renderItem(posterItem)}
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Comments ({commentItems.length})</Text>
          <div style={{ marginTop: 4 }}>
            {commentItems.map((c, i) => (
              <div key={c.comment_id || i} style={{ paddingLeft: 8, borderLeft: '2px solid #f0f0f0', marginBottom: 4 }}>
                {renderItem(c)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function IdentificationResultView({ result }) {
  const items = result.items || []
  if (items.length === 0) {
    // Backward compat: old schema
    const te = result.thread_entities || []
    if (te.length === 0) return <Text type="secondary">No entities identified</Text>
    return <div>{te.map((e, i) => <Tag key={i}>{e.name} <Text type="secondary">({e.type}, {e.mentions})</Text></Tag>)}</div>
  }
  const threadItems = items.filter(it => it.source_type === 'thread')
  const posterItems = items.filter(it => it.source_type === 'poster')
  const commentItems = items.filter(it => it.source_type === 'comment')
  const renderItem = (it, i) => (
    <div key={i} style={{ marginBottom: 6, paddingLeft: 8, borderLeft: '2px solid #d9d9d9' }}>
      {it.author && <Text type="secondary" style={{ fontSize: 10 }}>{it.author}</Text>}
      {it.comment_id && <Text code style={{ fontSize: 10, marginLeft: 4 }}>{it.comment_id}</Text>}
      <div>
        {(it.entities || []).map((e, j) => (
          <Tag key={j}>{e.name} <Text type="secondary">({e.type}, {e.mentions})</Text></Tag>
        ))}
      </div>
      {(it.topics || []).length > 0 && (
        <div>{it.topics.map((t, j) => <Tag key={j} color="purple">{t}</Tag>)}</div>
      )}
      {Object.keys(it.entity_topics || {}).length > 0 && (
        <div style={{ marginTop: 2 }}>
          {Object.entries(it.entity_topics).map(([ent, tops]) => (
            <span key={ent} style={{ marginRight: 8 }}>
              <Text strong style={{ fontSize: 11 }}>{ent}:</Text>{' '}
              {tops.map((t, j) => <Tag key={j} color="blue" style={{ fontSize: 10 }}>{t}</Tag>)}
            </span>
          ))}
        </div>
      )}
    </div>
  )
  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread (aggregated)</Text>
          {threadItems.map(renderItem)}
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster</Text>
          {posterItems.map(renderItem)}
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Comments ({commentItems.length})</Text>
          {commentItems.map(renderItem)}
        </div>
      )}
    </div>
  )
}

function EntitySentimentResultView({ result }) {
  const items = result.items || []
  if (items.length === 0) {
    // Backward compat: old schema
    const te = result.thread_entity_sentiments || []
    if (te.length === 0) return <Text type="secondary">No entity sentiment</Text>
    return (
      <Table dataSource={te} rowKey={(_, i) => i} size="small" pagination={false}
        columns={[
          { title: 'Entity', dataIndex: 'entity', width: 150 },
          { title: 'Sentiment', dataIndex: 'sentiment', width: 100,
            render: v => <Tag color={SENTIMENT_COLORS[v]}>{v}</Tag> },
          { title: 'Score', dataIndex: 'score', width: 70 },
          { title: 'Context', dataIndex: 'context', ellipsis: true },
        ]}
      />
    )
  }
  const threadItems = items.filter(it => it.source_type === 'thread')
  const posterItems = items.filter(it => it.source_type === 'poster')
  const commentItems = items.filter(it => it.source_type === 'comment')
  const columns = [
    { title: 'Entity', dataIndex: 'entity', width: 130 },
    { title: 'Sentiment', dataIndex: 'sentiment', width: 90,
      render: v => <Tag color={SENTIMENT_COLORS[v]}>{v}</Tag> },
    { title: 'Score', dataIndex: 'score', width: 60 },
    { title: 'Tags', width: 140, render: (_, r) => (
      <Space size={2} wrap>
        {(r.tags || []).map(t => <Tag key={t} style={{ fontSize: 10 }}>{t}</Tag>)}
      </Space>
    )},
    { title: 'Context', dataIndex: 'context', ellipsis: true },
  ]
  const commentCols = [
    { title: 'Author', dataIndex: 'author', width: 100 },
    { title: 'ID', dataIndex: 'comment_id', width: 90, render: v => <Text code style={{ fontSize: 10 }}>{v}</Text> },
    ...columns,
  ]
  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread (aggregated)</Text>
          <Table dataSource={threadItems} rowKey={(_, i) => `t${i}`} size="small" pagination={false} columns={columns} />
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster</Text>
          <Table dataSource={posterItems} rowKey={(_, i) => `p${i}`} size="small" pagination={false} columns={columns} />
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Comments ({commentItems.length})</Text>
          <Table dataSource={commentItems} rowKey={(_, i) => `c${i}`} size="small" pagination={false} columns={commentCols} />
        </div>
      )}
    </div>
  )
}

function PairwiseResultView({ result }) {
  const comps = result.comparisons || []
  if (comps.length === 0) return <Text type="secondary">No comparisons</Text>

  const cols = [
    { title: 'A', dataIndex: 'entity_a', width: 120 },
    { title: 'B', dataIndex: 'entity_b', width: 120 },
    { title: 'Topics', width: 160,
      render: (_, r) => {
        const topics = r.topics || (r.dimension ? [r.dimension] : [])
        return topics.length > 0
          ? <Space size={2} wrap>{topics.map(t => <Tag key={t} style={{ fontSize: 10 }}>{t}</Tag>)}</Space>
          : <Text type="secondary">—</Text>
      }
    },
    { title: 'Winner', dataIndex: 'winner', width: 120,
      render: v => <Text strong>{v}</Text> },
    { title: 'Intensity', dataIndex: 'score_delta', width: 80,
      render: v => <Text style={{ color: v > 0 ? '#52c41a' : v < 0 ? '#ff4d4f' : undefined }}>{v > 0 ? '+' : ''}{v}</Text> },
    { title: 'Evidence', dataIndex: 'evidence', ellipsis: true },
  ]

  const hasSourceType = comps.some(c => !!c.source_type)
  if (!hasSourceType) {
    return (
      <Table dataSource={comps} rowKey={(_, i) => i} size="small" pagination={false}
        columns={cols}
      />
    )
  }

  const threadItems = comps.filter(c => c.source_type === 'thread')
  const posterItems = comps.filter(c => c.source_type === 'poster')
  const commentItems = comps.filter(c => c.source_type === 'comment')

  const commentCols = [
    { title: 'Author', dataIndex: 'author', width: 100 },
    { title: 'ID', dataIndex: 'comment_id', width: 100, render: v => <Text code style={{ fontSize: 10 }}>{v}</Text> },
    ...cols,
  ]

  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread Comparisons</Text>
          <Table dataSource={threadItems} rowKey={(_, i) => `t${i}`} size="small" pagination={false}
            columns={cols}
          />
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster Comparisons</Text>
          <Table dataSource={posterItems} rowKey={(_, i) => `p${i}`} size="small" pagination={false}
            columns={cols}
          />
        </div>
      )}
      {commentItems.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Comment Comparisons ({commentItems.length})</Text>
          <Table dataSource={commentItems} rowKey={(_, i) => `c${i}`} size="small" pagination={false}
            columns={commentCols}
          />
        </div>
      )}
    </div>
  )
}

function DimensionResultView({ result }) {
  const dims = result.dimensions || []
  if (dims.length === 0) return <Text type="secondary">No dimensions</Text>
  return (
    <Table dataSource={dims} rowKey={(_, i) => i} size="small" pagination={false}
      columns={[
        { title: 'Dimension', dataIndex: 'name', width: 150 },
        { title: 'Score', dataIndex: 'score', width: 80,
          render: (v, r) => <Text strong>{v}/{r.max_score || 5}</Text> },
        { title: 'Tags', width: 150, render: (_, r) => (
          <Space size={2} wrap>
            {(r.tags || []).map(t => <Tag key={t} color="orange" style={{ fontSize: 10 }}>{t}</Tag>)}
          </Space>
        )},
        { title: 'Evidence', dataIndex: 'evidence', ellipsis: true },
        { title: 'Entity Scores', width: 220, render: (_, r) => (
          <Space size={4} wrap>
            {Object.entries(r.entity_scores || {}).filter(([, sc]) => sc != null).map(([ent, sc]) => (
              <Tag key={ent} style={{ fontSize: 10 }}>{ent}: {sc}</Tag>
            ))}
          </Space>
        )},
      ]}
    />
  )
}

function TopicTaggingResultView({ result }) {
  const items = result.items || []
  const flagged = result.flagged_comments || []
  if (items.length === 0 && flagged.length === 0) {
    // Backward compat: old schema
    const tt = result.thread_topics || []
    if (tt.length === 0) return <Text type="secondary">No topics</Text>
    return <div>{tt.map((t, i) => <Tag key={i} color="purple">{t.tag} <Text type="secondary">({(t.confidence * 100).toFixed(0)}%)</Text></Tag>)}</div>
  }
  const threadItems = items.filter(it => it.source_type === 'thread')
  const posterItems = items.filter(it => it.source_type === 'poster')
  const renderTopicItem = (it, i) => (
    <div key={i} style={{ marginBottom: 4, paddingLeft: 8, borderLeft: '2px solid #d9d9d9' }}>
      {it.author && <Text type="secondary" style={{ fontSize: 10 }}>{it.author}</Text>}
      <div>
        <Tag color="purple">{it.tag} <Text type="secondary">({(it.confidence * 100).toFixed(0)}%)</Text></Tag>
        {it.entity && <Tag color="blue">{it.entity}</Tag>}
      </div>
      {it.evidence && <Text type="secondary" style={{ fontSize: 10 }}>{it.evidence}</Text>}
    </div>
  )
  return (
    <div>
      {threadItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Thread Topics</Text>
          {threadItems.map(renderTopicItem)}
        </div>
      )}
      {posterItems.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>Original Poster Topics</Text>
          {posterItems.map(renderTopicItem)}
        </div>
      )}
      {flagged.length > 0 && (
        <div>
          <Text type="secondary" style={{ fontSize: 11 }}>Important Comments ({flagged.length})</Text>
          {flagged.map((fc, i) => (
            <div key={i} style={{ marginBottom: 6, paddingLeft: 8, borderLeft: '2px solid #faad14' }}>
              <div>
                {fc.author && <Text type="secondary" style={{ fontSize: 10 }}>{fc.author}</Text>}
                {fc.comment_id && <Text code style={{ fontSize: 10, marginLeft: 4 }}>{fc.comment_id}</Text>}
              </div>
              <div style={{ fontSize: 11 }}>{fc.reason}</div>
              <div>
                {(fc.topics || []).map((t, j) => <Tag key={j} color="purple" style={{ fontSize: 10 }}>{t}</Tag>)}
                {fc.entity && <Tag color="blue" style={{ fontSize: 10 }}>{fc.entity}</Tag>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function AnalysisTab({ selectedProject, projects, loadProjects, jobs = [] }) {
  const { models: MODEL_OPTIONS } = useAvailableModels('gpt-5.4-mini')
  const [running, setRunning] = useState(false)
  const [steps, setSteps] = useState(['sentiment', 'keywords', 'topics', 'summarize'])
  const [guidance, setGuidance] = useState('')
  const [guidanceDirty, setGuidanceDirty] = useState(false)
  const [showLogs, setShowLogs] = useState(false)
  const [logLines, setLogLines] = useState([])
  const [status, setStatus] = useState({ step: null, state: 'idle', steps: [], completed_steps: [] })
  const [runName, setRunName] = useState('')
  const [runs, setRuns] = useState([])
  const logPoll = useRef(null)
  const [selectedJobIds, setSelectedJobIds] = useState([])  // [] = all datasets

  // Topic management state (moved from TopicsTab)
  const [topics, setTopics] = useState([])
  const [topicsLoading, setTopicsLoading] = useState(false)
  const [editingKey, setEditingKey] = useState(null)
  const [editRecord, setEditRecord] = useState({})
  const [newTopic, setNewTopic] = useState({ name: '', group_name: '', description: '', rules_json: '' })
  const [showCreate, setShowCreate] = useState(false)
  const [uploadLoading, setUploadLoading] = useState(false)
  const csvRef = useRef(null)
  const analysisCfgRef = useRef(null)
  const [importExportBusy, setImportExportBusy] = useState(false)
  const [suggestModalOpen, setSuggestModalOpen] = useState(false)
  const [suggestSampleSize, setSuggestSampleSize] = useState(30)
  const [suggestUseAllContent, setSuggestUseAllContent] = useState(false)
  const [suggestMaxTopics, setSuggestMaxTopics] = useState(10)
  const [suggestRunning, setSuggestRunning] = useState(false)

  // --- Modular Pipeline Config State ---
  const [pipelineConfig, setPipelineConfig] = useState({ analyses: [], llm_groups: [], prompt_libraries: [], pipeline: 'builtin' })
  const [pipelineDirty, setPipelineDirty] = useState(false)
  const [pipelineRunning, setPipelineRunning] = useState(false)
  const [pipelineStatus, setPipelineStatus] = useState({ state: 'idle', progress: 0, total: 0 })
  const [pipelineLogs, setPipelineLogs] = useState([])
  const [showPipelineLogs, setShowPipelineLogs] = useState(false)
  const [pipelineRunName, setPipelineRunName] = useState('')
  const [pipelineResults, setPipelineResults] = useState(null)  // {threads, meta}
  const [resultsRunId, setResultsRunId] = useState(null)
  const [resultsModalOpen, setResultsModalOpen] = useState(false)
  const pipelinePoll = useRef(null)
  const [promptModal, setPromptModal] = useState({ open: false, specId: null, label: '' })
  const [promptText, setPromptText] = useState('')
  const [defaultPrompts, setDefaultPrompts] = useState({})
  const [promptsLoading, setPromptsLoading] = useState(false)
  const [usePreview, setUsePreview] = useState(false)
  const [availableTags, setAvailableTags] = useState([])  // [{id, name, total_matched}]
  const [sampleSize, setSampleSize] = useState(0)  // 0 = all threads
  const [pipelinePromptPreview, setPipelinePromptPreview] = useState(null)  // null or [{group_id, model, analyses, system_prompt}]

  const project = projects?.find(p => p.id === selectedProject)

  // Sync guidance from project
  useEffect(() => {
    if (project) {
      setGuidance(project.analysis_guidance || '')
      setGuidanceDirty(false)
    }
  }, [project?.id, project?.analysis_guidance])

  useEffect(() => {
    if (selectedProject) {
      fetchStatus(); loadRuns(); loadTopics()
      // Load available tags for filtering
      api.get(`/tags/${selectedProject}`).then(res => {
        setAvailableTags((res.data || []).filter(t => t.total_matched > 0))
      }).catch(() => {})
    }
  }, [selectedProject])

  // --- Topics CRUD ---
  const loadTopics = useCallback(() => {
    if (!selectedProject) return
    setTopicsLoading(true)
    api.get('/topics', { params: { project_id: selectedProject } })
      .then(r => setTopics(Array.isArray(r.data) ? r.data : []))
      .catch(() => setTopics([]))
      .finally(() => setTopicsLoading(false))
  }, [selectedProject])

  const handleCreateTopic = async () => {
    if (!newTopic.name.trim()) { message.warning('Topic name is required'); return }
    try {
      await api.post('/topics', { project_id: selectedProject, ...newTopic })
      message.success('Topic created')
      setNewTopic({ name: '', group_name: '', description: '', rules_json: '' })
      setShowCreate(false)
      loadTopics()
    } catch { message.error('Failed to create topic') }
  }
  const handleSaveEdit = async (id) => {
    try {
      await api.put(`/topics/${id}`, editRecord)
      message.success('Topic updated'); setEditingKey(null); loadTopics()
    } catch { message.error('Failed to update') }
  }
  const handleDeleteTopic = async (id) => {
    try { await api.delete(`/topics/${id}`); message.success('Deleted'); loadTopics() }
    catch { message.error('Failed') }
  }
  const handleCSVUpload = async (e) => {
    const file = e.target.files?.[0]; if (!file) return; e.target.value = ''
    setUploadLoading(true)
    try {
      const fd = new FormData(); fd.append('file', file)
      const res = await api.post(`/topics/upload-csv?project_id=${selectedProject}`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
      message.success(`Uploaded: ${res.data.created} created, ${res.data.skipped} skipped`); loadTopics()
    } catch (err) { message.error(err.response?.data?.detail || 'Upload failed') }
    setUploadLoading(false)
  }
  const handleClearAll = () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    Modal.confirm({
      title: 'Clear all topics?',
      content: `This will delete all ${topics.length} topics and their post associations for this project.`,
      okText: 'Clear All', okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const res = await api.delete(`/topics/clear-all/${selectedProject}`)
          message.success(`Cleared ${res.data.deleted} topics`); loadTopics()
        } catch { message.error('Failed to clear topics') }
      },
    })
  }
  const handleExportCSV = () => {
    window.open(`${api.defaults.baseURL}/topics/export-csv?project_id=${selectedProject}`, '_blank')
  }

  const handleSuggestTopics = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    setSuggestRunning(true)
    try {
      const res = await api.post('/topics/suggest-llm', {
        project_id: selectedProject,
        sample_size: suggestSampleSize,
        include_all_content: suggestUseAllContent,
        max_topics: suggestMaxTopics,
      })
      message.success(res.data.detail || 'Topics suggested')
      setSuggestModalOpen(false)
      loadTopics()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to suggest topics')
    }
    setSuggestRunning(false)
  }

  const handleExportAnalysisConfig = () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const payload = {
      version: 1,
      project_id: selectedProject,
      classic: {
        steps,
        topic_configuration: {
          topics: (topics || []).map(t => ({
            name: t.name || '',
            description: t.description || '',
            group_name: t.group_name || '',
            rules_json: t.rules_json || '',
            source: t.source || 'manual',
          })),
        },
      },
      modular: {
        pipeline_config: pipelineConfig,
      },
      run_options: {
        use_preview: !!usePreview,
      },
      project: {
        analysis_guidance: guidance || '',
      },
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `analysis-config-${selectedProject}.json`
    a.click()
    URL.revokeObjectURL(url)
    message.success('Analysis page config exported')
  }

  const handleImportAnalysisConfig = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!selectedProject) { message.warning('Select a project first'); return }

    setImportExportBusy(true)
    try {
      const text = await file.text()
      const cfg = JSON.parse(text)

      if (Array.isArray(cfg?.classic?.steps)) {
        setSteps(cfg.classic.steps)
      }

      if (cfg?.run_options?.use_preview != null) {
        setUsePreview(!!cfg.run_options.use_preview)
      }

      const importedPipeline = cfg?.modular?.pipeline_config
      if (importedPipeline?.analyses && importedPipeline?.llm_groups) {
        const normalized = {
          analyses: importedPipeline.analyses || [],
          llm_groups: importedPipeline.llm_groups || [],
          prefilters: importedPipeline.prefilters || [],
          prompt_libraries: importedPipeline.prompt_libraries || [],
          pipeline: importedPipeline.pipeline || 'builtin',
          max_workers: importedPipeline.max_workers || 8,
        }
        setPipelineConfig(normalized)
        await api.put(`/jobs/pipeline-config/${selectedProject}`, normalized)
        setPipelineDirty(false)
      }

      if (cfg?.project?.analysis_guidance != null && project) {
        const nextGuidance = String(cfg.project.analysis_guidance || '')
        setGuidance(nextGuidance)
        setGuidanceDirty(false)
        await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: nextGuidance })
        loadProjects()
      }

      const importTopics = cfg?.classic?.topic_configuration?.topics
      if (Array.isArray(importTopics)) {
        await api.post('/topics/import-config', {
          project_id: selectedProject,
          replace: true,
          topics: importTopics.map(t => ({
            name: String(t?.name || '').trim(),
            description: String(t?.description || ''),
            group_name: String(t?.group_name || ''),
            rules_json: String(t?.rules_json || ''),
            source: String(t?.source || 'manual'),
          })),
        })
        loadTopics()
      }

      message.success('Analysis page config imported')
    } catch (err) {
      message.error(err?.response?.data?.detail || 'Failed to import analysis config')
    }
    setImportExportBusy(false)
  }

  const topicMenuItems = [
    { key: 'import', icon: <UploadOutlined />, label: 'Import from CSV' },
    { key: 'export', icon: <ExportOutlined />, label: 'Export to CSV', disabled: topics.length === 0 },
    { type: 'divider' },
    { key: 'refresh', icon: <ReloadOutlined />, label: 'Refresh' },
    { type: 'divider' },
    { key: 'clear', icon: <ClearOutlined />, label: 'Clear All', danger: true },
  ]
  const handleTopicMenu = ({ key }) => {
    if (key === 'import') csvRef.current?.click()
    else if (key === 'export') handleExportCSV()
    else if (key === 'refresh') loadTopics()
    else if (key === 'clear') handleClearAll()
  }

  const topicColumns = [
    { title: 'Name', dataIndex: 'name', width: 180,
      render: (v, r) => editingKey === r.id
        ? <Input size="small" value={editRecord.name} onChange={e => setEditRecord(p => ({ ...p, name: e.target.value }))} />
        : <Text strong>{v}</Text> },
    { title: 'Group', dataIndex: 'group_name', width: 130,
      render: (v, r) => editingKey === r.id
        ? <Input size="small" value={editRecord.group_name} onChange={e => setEditRecord(p => ({ ...p, group_name: e.target.value }))} />
        : v || <Text type="secondary">—</Text> },
    { title: 'Rules', dataIndex: 'rules_json', ellipsis: true,
      render: (v, r) => editingKey === r.id
        ? <Input size="small" value={editRecord.rules_json} onChange={e => setEditRecord(p => ({ ...p, rules_json: e.target.value }))} placeholder='"keyword" AND "other"' />
        : v ? <Tooltip title={v}><Tag>{v.slice(0, 40)}…</Tag></Tooltip> : <Text type="secondary">—</Text> },
    { title: 'Src', dataIndex: 'source', width: 60, render: v => <Tag color={v === 'llm' ? 'purple' : 'blue'}>{v}</Tag> },
    { title: '#', dataIndex: 'post_count', width: 50, align: 'right' },
    { title: '', width: 100, align: 'right',
      render: (_, r) => editingKey === r.id ? (
        <Space>
          <Button size="small" icon={<CheckOutlined />} type="primary" onClick={() => handleSaveEdit(r.id)} />
          <Button size="small" icon={<CloseOutlined />} onClick={() => setEditingKey(null)} />
        </Space>
      ) : (
        <Space>
          <Button size="small" icon={<EditOutlined />} onClick={() => { setEditingKey(r.id); setEditRecord({ name: r.name, group_name: r.group_name, rules_json: r.rules_json, description: r.description }) }} />
          <Popconfirm title="Delete?" onConfirm={() => handleDeleteTopic(r.id)} okButtonProps={{ danger: true }}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ) },
  ]

  // --- Runs management ---
  const loadRuns = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
      setRuns(Array.isArray(res.data) ? res.data : [])
    } catch { setRuns([]) }
  }

  const deleteRun = async (runId) => {
    try {
      await api.delete(`/jobs/analysis-runs/${runId}`)
      message.success('Run deleted')
      loadRuns()
    } catch { message.error('Failed to delete run') }
  }

  const saveGuidance = async () => {
    if (!project) return
    try {
      await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: guidance })
      setGuidanceDirty(false); message.success('Guidance saved'); loadProjects()
    } catch { message.error('Failed to save guidance') }
  }

  const fetchStatus = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/analysis-status/${selectedProject}`)
      setStatus(res.data)
      if (res.data.state === 'done' || res.data.state === 'failed') { setRunning(false); loadRuns(); refreshHeaderRuns?.() }
    } catch { /* ignore */ }
  }

  const fetchLogs = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/analysis-logs/${selectedProject}`, { params: { tail: 300 } })
      setLogLines(res.data.lines || [])
    } catch { /* ignore */ }
  }

  useEffect(() => {
    if (running || showLogs) {
      fetchStatus(); fetchLogs()
      logPoll.current = setInterval(() => { fetchStatus(); fetchLogs() }, 3000)
    }
    return () => { if (logPoll.current) clearInterval(logPoll.current) }
  }, [running, showLogs, selectedProject])

  const handleRun = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    if (steps.length === 0) { message.warning('Select at least one step'); return }
    if (guidanceDirty && project) {
      await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: guidance }); loadProjects()
    }
    setRunning(true); setShowLogs(true); setLogLines([])
    try {
      const res = await api.post('/jobs/analyze', {
        project_id: selectedProject,
        steps,
        run_name: runName || '',
        // Topic suggestion is now an explicit pre-run action in Topic Configuration.
        use_llm_topics: false,
        job_ids: selectedJobIds.length > 0 ? selectedJobIds : [],
      })
      message.success(`Analysis started: ${res.data.run_name}`)
      setRunName('')
    } catch { message.error('Failed to start analysis'); setRunning(false) }
  }

  // --- Modular Pipeline CRUD ---
  const loadPipelineConfig = useCallback(async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-config/${selectedProject}`)
      const cfg = res.data || {}
      setPipelineConfig({
        analyses: cfg.analyses || [],
        llm_groups: cfg.llm_groups || [{ id: 1, model: MODEL_OPTIONS[0]?.value || '', analyses: [] }],
        prefilters: cfg.prefilters || [],
        prompt_libraries: cfg.prompt_libraries || [],
        pipeline: cfg.pipeline || 'builtin',
        max_workers: cfg.max_workers || 8,
      })
      setPipelineDirty(false)
    } catch { /* ignore */ }
  }, [selectedProject])

  useEffect(() => { if (selectedProject) loadPipelineConfig() }, [selectedProject, loadPipelineConfig])

  const savePipelineConfig = async () => {
    if (!selectedProject) return
    try {
      await api.put(`/jobs/pipeline-config/${selectedProject}`, pipelineConfig)
      message.success('Pipeline config saved')
      setPipelineDirty(false)
    } catch (err) { message.error(err.response?.data?.detail || 'Failed to save') }
  }

  // --- Prompt edit modal helpers ---
  const loadDefaultPrompts = async () => {
    if (!selectedProject) return
    setPromptsLoading(true)
    try {
      const res = await api.get(`/jobs/pipeline-default-prompts/${selectedProject}`)
      setDefaultPrompts(res.data.prompts || {})
    } catch { /* ignore */ }
    setPromptsLoading(false)
  }

  const openPromptModal = async (specId, label) => {
    // Load fresh defaults if not loaded
    let prompts = defaultPrompts
    if (!Object.keys(defaultPrompts).length) {
      setPromptsLoading(true)
      try {
        const res = await api.get(`/jobs/pipeline-default-prompts/${selectedProject}`)
        prompts = res.data.prompts || {}
        setDefaultPrompts(prompts)
      } catch { /* ignore */ }
      setPromptsLoading(false)
    }
    const spec = pipelineConfig.analyses.find(a => a.id === specId)
    const override = spec?.config?.prompt_override || ''
    setPromptText(override || prompts[specId] || '')
    setPromptModal({ open: true, specId, label })
  }

  const savePromptOverride = () => {
    const specId = promptModal.specId
    const defaultText = defaultPrompts[specId] || ''
    // If user set it back to the default, clear the override
    const isDefault = promptText.trim() === defaultText.trim()
    updateAnalysisConfig(specId, { prompt_override: isDefault ? '' : promptText })
    setPromptModal({ open: false, specId: null, label: '' })
    message.success('Prompt saved for this analysis')
  }

  const resetPromptToDefault = () => {
    const specId = promptModal.specId
    setPromptText(defaultPrompts[specId] || '')
  }

  const updatePipelineConfig = (updates) => {
    setPipelineConfig(prev => ({ ...prev, ...updates }))
    setPipelineDirty(true)
  }

  // Toggle an analysis type on/off
  const toggleAnalysis = (type, enabled) => {
    const existing = pipelineConfig.analyses.find(a => a.id === type)
    let analyses
    if (enabled && !existing) {
      analyses = [...pipelineConfig.analyses, { id: type, type, enabled: true, config: {} }]
    } else if (!enabled && existing) {
      analyses = pipelineConfig.analyses.filter(a => a.id !== type)
    } else {
      analyses = pipelineConfig.analyses.map(a => a.id === type ? { ...a, enabled } : a)
    }
    // Auto-assign to group 1 if not in any group
    let groups = [...pipelineConfig.llm_groups]
    if (enabled && groups.length > 0) {
      const inAny = groups.some(g => g.analyses.includes(type))
      if (!inAny) {
        groups = groups.map((g, i) => i === 0 ? { ...g, analyses: [...g.analyses, type] } : g)
      }
    } else if (!enabled) {
      groups = groups.map(g => ({ ...g, analyses: g.analyses.filter(a => a !== type) }))
    }
    updatePipelineConfig({ analyses, llm_groups: groups })
  }

  // Update per-type config
  const updateAnalysisConfig = (specId, config) => {
    updatePipelineConfig({
      analyses: pipelineConfig.analyses.map(a => a.id === specId ? { ...a, config: { ...a.config, ...config } } : a),
    })
  }

  // Add/remove LLM groups
  const addGroup = () => {
    const maxId = Math.max(0, ...pipelineConfig.llm_groups.map(g => g.id))
    updatePipelineConfig({
      llm_groups: [...pipelineConfig.llm_groups, { id: maxId + 1, model: MODEL_OPTIONS[0]?.value || '', analyses: [] }],
    })
  }
  const removeGroup = (gid) => {
    // Move analyses from deleted group to group 1
    const deleted = pipelineConfig.llm_groups.find(g => g.id === gid)
    let groups = pipelineConfig.llm_groups.filter(g => g.id !== gid)
    if (deleted?.analyses?.length > 0 && groups.length > 0) {
      groups = groups.map((g, i) => i === 0
        ? { ...g, analyses: [...new Set([...g.analyses, ...deleted.analyses])] }
        : g
      )
    }
    updatePipelineConfig({ llm_groups: groups })
  }
  const updateGroup = (gid, updates) => {
    updatePipelineConfig({
      llm_groups: pipelineConfig.llm_groups.map(g => g.id === gid ? { ...g, ...updates } : g),
    })
  }
  // Move an analysis from one group to another
  const moveAnalysisToGroup = (specId, fromGid, toGid) => {
    updatePipelineConfig({
      llm_groups: pipelineConfig.llm_groups.map(g => {
        if (g.id === fromGid) return { ...g, analyses: g.analyses.filter(a => a !== specId) }
        if (g.id === toGid) return { ...g, analyses: [...g.analyses, specId] }
        return g
      }),
    })
  }

  // Prefilter CRUD
  const addPrefilter = () => {
    const ids = (pipelineConfig.prefilters || []).map(p => p.id)
    let idx = 1
    while (ids.includes(`filter_${idx}`)) idx++
    const newPf = { id: `filter_${idx}`, name: `Filter ${idx}`, tag_ids: [], match_mode: 'any', threshold: 0.5 }
    updatePipelineConfig({ prefilters: [...(pipelineConfig.prefilters || []), newPf] })
  }
  const updatePrefilter = (pfId, updates) => {
    updatePipelineConfig({
      prefilters: (pipelineConfig.prefilters || []).map(p => p.id === pfId ? { ...p, ...updates } : p),
    })
  }
  const removePrefilter = (pfId) => {
    updatePipelineConfig({
      prefilters: (pipelineConfig.prefilters || []).filter(p => p.id !== pfId),
    })
  }

  // Prompt Library CRUD
  const DEFAULT_LIBRARIES = [
    { id: 'topics', label: 'Topics / Tags', content: '' },
    { id: 'entities', label: 'Entities', content: '' },
  ]
  const addLibrary = () => {
    const ids = (pipelineConfig.prompt_libraries || []).map(l => l.id)
    let idx = 1
    while (ids.includes(`library_${idx}`)) idx++
    updatePipelineConfig({
      prompt_libraries: [...(pipelineConfig.prompt_libraries || []), { id: `library_${idx}`, label: `Library ${idx}`, content: '' }],
    })
  }
  const updateLibrary = (libId, updates) => {
    updatePipelineConfig({
      prompt_libraries: (pipelineConfig.prompt_libraries || []).map(l => l.id === libId ? { ...l, ...updates } : l),
    })
  }
  const removeLibrary = (libId) => {
    updatePipelineConfig({
      prompt_libraries: (pipelineConfig.prompt_libraries || []).filter(l => l.id !== libId),
    })
  }
  const initDefaultLibraries = () => {
    const existing = (pipelineConfig.prompt_libraries || []).map(l => l.id)
    const toAdd = DEFAULT_LIBRARIES.filter(d => !existing.includes(d.id))
    if (toAdd.length > 0) {
      updatePipelineConfig({
        prompt_libraries: [...(pipelineConfig.prompt_libraries || []), ...toAdd],
      })
    }
  }

  // Preview combined pipeline prompt(s)
  const handlePreviewPipelinePrompt = async () => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    if (pipelineDirty) await savePipelineConfig()
    try {
      const res = await api.get(`/jobs/pipeline-prompt-preview/${selectedProject}`)
      setPipelinePromptPreview(res.data.groups || [])
    } catch {
      message.error('Failed to preview pipeline prompt')
    }
  }

  // Run modular pipeline
  const handleRunPipeline = async (overrides = {}) => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const enabledAnalyses = pipelineConfig.analyses.filter(a => a.enabled)
    if (enabledAnalyses.length === 0) { message.warning('Enable at least one analysis type'); return }
    if (pipelineDirty) await savePipelineConfig()
    setPipelineRunning(true); setShowPipelineLogs(true); setPipelineLogs([])
    pipelineDoneHandled.current = false
    try {
      const res = await api.post('/jobs/run-pipeline', {
        project_id: selectedProject,
        run_name: pipelineRunName || '',
        use_preview: usePreview,
        sample_size: overrides.sample_size ?? sampleSize,
        continue_run_id: overrides.continue_run_id ?? 0,
        job_ids: selectedJobIds.length > 0 ? selectedJobIds : [],
      })
      message.success(`Pipeline started: ${res.data.run_name}`)
      setPipelineRunName('')
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start pipeline')
      setPipelineRunning(false)
    }
  }

  // Run both modular + classic as a single combined run
  const handleRunBoth = async (overrides = {}) => {
    if (!selectedProject) { message.warning('Select a project first'); return }
    const hasModular = pipelineConfig.analyses.filter(a => a.enabled).length > 0
    const hasClassic = steps.length > 0
    if (!hasModular && !hasClassic) { message.warning('Enable at least one analysis'); return }
    if (pipelineDirty && hasModular) await savePipelineConfig()
    if (guidanceDirty && project) {
      await api.put(`/projects/${project.id}`, { ...project, analysis_guidance: guidance }); loadProjects()
    }
    const combinedName = pipelineRunName || runName || ''
    setPipelineRunning(hasModular); setShowPipelineLogs(hasModular); setPipelineLogs([])
    if (hasModular) pipelineDoneHandled.current = false
    setRunning(hasClassic); setShowLogs(hasClassic); setLogLines([])
    try {
      const res = await api.post('/jobs/run-combined', {
        project_id: selectedProject,
        run_name: combinedName,
        classic_steps: hasClassic ? steps : [],
        use_llm_topics: false,
        use_preview: usePreview,
        sample_size: overrides.sample_size ?? sampleSize,
        continue_run_id: overrides.continue_run_id ?? 0,
        job_ids: selectedJobIds.length > 0 ? selectedJobIds : [],
      })
      message.success(`Combined analysis started: ${res.data.run_name}`)
      setPipelineRunName(''); setRunName('')
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start combined analysis')
      setPipelineRunning(false); setRunning(false)
    }
  }

  // Poll pipeline status + logs
  const pipelineDoneHandled = useRef(false)
  const fetchPipelineStatus = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-status/${selectedProject}`)
      setPipelineStatus(res.data)
      if (res.data.state === 'done' || res.data.state === 'failed') {
        setPipelineRunning(false)
        if (!pipelineDoneHandled.current) {
          pipelineDoneHandled.current = true
          loadRuns()
          refreshHeaderRuns?.()
          if (res.data.state === 'done' && res.data.run_id) loadPipelineResults(res.data.run_id)
        }
      }
    } catch { /* ignore */ }
  }
  const fetchPipelineLogs = async () => {
    if (!selectedProject) return
    try {
      const res = await api.get(`/jobs/pipeline-logs/${selectedProject}`, { params: { tail: 300 } })
      setPipelineLogs(res.data.lines || [])
    } catch { /* ignore */ }
  }
  const loadPipelineResults = async (runId) => {
    try {
      const res = await api.get(`/jobs/pipeline-results/${runId}`)
      setPipelineResults({ threads: res.data.threads || [], meta: res.data.meta || {} })
      setResultsRunId(runId)
      setResultsModalOpen(true)
    } catch (err) {
      message.error('Failed to load pipeline results: ' + (err.response?.data?.detail || err.message))
      setPipelineResults(null)
    }
  }

  useEffect(() => {
    if (pipelineRunning || showPipelineLogs) {
      fetchPipelineStatus(); fetchPipelineLogs()
      pipelinePoll.current = setInterval(() => { fetchPipelineStatus(); fetchPipelineLogs() }, 3000)
    }
    return () => { if (pipelinePoll.current) clearInterval(pipelinePoll.current) }
  }, [pipelineRunning, showPipelineLogs, selectedProject])

  const stepOrder = ['sentiment', 'keywords', 'topics', 'summarize']
  const activeSteps = stepOrder.filter(s => steps.includes(s))
  const completedSteps = status.completed_steps || []
  let currentStepIdx = -1
  if (status.state === 'running' || status.state === 'done') {
    const si = activeSteps.indexOf(status.step)
    currentStepIdx = si >= 0 ? si : activeSteps.length
  }
  if (status.step === 'all' && status.state === 'done') currentStepIdx = activeSteps.length

  const RUN_STATUS_COLORS = { done: 'success', failed: 'error', running: 'processing', pending: 'default' }

  const analysisJobOptions = jobs.map(j => {
    const cfg = j.config || {}
    const subs = cfg.subreddits?.filter(Boolean) || []
    const parts = []
    if (subs.length > 0) parts.push(`r/${subs.slice(0, 2).join(', r/')}${subs.length > 2 ? ` +${subs.length - 2}` : ''}`)
    const label = parts.length > 0 ? `${j.id.slice(0, 8)} — ${parts.join(' · ')}` : `${j.id.slice(0, 8)} — ${j.source_type}`
    return { value: j.id, label }
  })

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>Datasets:</Text>
        <Select
          mode="multiple"
          size="small"
          style={{ minWidth: 300, maxWidth: 600 }}
          value={selectedJobIds}
          onChange={setSelectedJobIds}
          options={analysisJobOptions}
          placeholder="All datasets"
          allowClear
          maxTagCount={2}
        />
        {selectedJobIds.length > 0 && (
          <Text type="secondary" style={{ fontSize: 11 }}>Analysis will scope to {selectedJobIds.length} selected dataset{selectedJobIds.length > 1 ? 's' : ''}</Text>
        )}
        {selectedJobIds.length === 0 && jobs.length > 0 && (
          <Text type="secondary" style={{ fontSize: 11 }}>All {jobs.length} dataset{jobs.length > 1 ? 's' : ''} will be analyzed</Text>
        )}
      </div>

      {/* 1. Project Context (compact) */}
      {project && (
        <div style={{ marginBottom: 12, fontSize: 12, padding: '6px 12px', background: '#fafafa', borderRadius: 6 }}>
          <Text type="secondary">Project context sent to LLM: </Text>
          <Tag size="small">{project.target_company || 'No company'}</Tag>
          {project.competitors?.length > 0 && (<>vs {project.competitors.map(c => <Tag key={c} size="small">{c}</Tag>)}</>)}
          {project.aspect_categories?.length > 0 && (<> | Aspects: {project.aspect_categories.map(a => <Tag key={a} size="small" color="blue">{a}</Tag>)}</>)}
        </div>
      )}

      {/* Modular Analysis Pipeline */}
      <Card size="small" style={{ marginBottom: 16 }}
        title="Modular Analysis Pipeline"
        extra={
          <Space size={4}>
            {pipelineDirty && <Button size="small" type="primary" onClick={savePipelineConfig}>Save Config</Button>}
            <Dropdown menu={{ items: [
              { key: 'export', icon: <DownloadOutlined />, label: 'Export Analysis Page Config' },
              { key: 'import', icon: <UploadOutlined />, label: 'Import Analysis Page Config' },
            ], onClick: ({ key }) => {
              if (key === 'export') {
                handleExportAnalysisConfig()
              } else if (key === 'import') {
                analysisCfgRef.current?.click()
              }
            }}} trigger={['click']}>
              <Button size="small" icon={<MoreOutlined />} loading={importExportBusy} />
            </Dropdown>
            <input
              ref={analysisCfgRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              onChange={handleImportAnalysisConfig}
            />
          </Space>
        }
      >
        <Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 12 }}>
          Configure which analyses to run per thread. Group analyses into LLM calls and choose a model per group.
          Each thread is sent once per group, with all grouped analyses combined into a single prompt.
        </Paragraph>

        {/* Prompt Libraries — shared context for all analyses */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <Text strong>Prompt Libraries <Text type="secondary" style={{ fontWeight: 'normal', fontSize: 12 }}>(shared context for all analyses)</Text></Text>
          <Space size={4}>
            {(pipelineConfig.prompt_libraries || []).length === 0 && (
              <Button size="small" onClick={initDefaultLibraries}>Add Defaults</Button>
            )}
            <Button size="small" icon={<PlusOutlined />} onClick={addLibrary}>Add Library</Button>
          </Space>
        </div>
        <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
          Define shared topics, entities, or other reference context here. These are injected into every LLM call
          as shared context. Use free text — you can specify whether tags are strict or just suggestions.
          Analysis-specific prompt overrides take precedence over these shared definitions.
        </Paragraph>
        {(pipelineConfig.prompt_libraries || []).map(lib => (
          <Card key={lib.id} size="small" style={{ marginBottom: 8, background: '#f9f0ff', borderColor: '#d3adf7' }}
            title={
              <Input size="small" style={{ width: 220, fontWeight: 600 }}
                value={lib.label || lib.id}
                onChange={e => updateLibrary(lib.id, { label: e.target.value })}
                placeholder="Library name"
              />
            }
            extra={
              <Button size="small" danger icon={<DeleteOutlined />}
                onClick={() => removeLibrary(lib.id)} />
            }
          >
            <Input.TextArea
              rows={4}
              value={lib.content || ''}
              onChange={e => updateLibrary(lib.id, { content: e.target.value })}
              placeholder={
                lib.id === 'topics'
                  ? 'e.g. Use these topic tags when classifying threads:\n- Mobile Banking\n- Customer Service\n- Fees & Pricing\n\nThese are suggestions — the LLM may propose additional tags if meaningful.'
                  : lib.id === 'entities'
                  ? 'e.g. The following entities (companies/brands) are of interest:\n- Wells Fargo (aliases: WF, WellsFargo)\n- Chase (aliases: JPMorgan Chase)\n\nAlways use the canonical name above.'
                  : 'Free-text reference content shared with all analyses...'
              }
              style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
            />
          </Card>
        ))}
        {(pipelineConfig.prompt_libraries || []).length > 0 && <div style={{ marginBottom: 16 }} />}

        {/* Analysis Types */}
        <Text strong style={{ display: 'block', marginBottom: 8 }}>Analysis Types</Text>
        <div style={{ marginBottom: 16 }}>
          {ANALYSIS_TYPES.map(at => {
            const spec = pipelineConfig.analyses.find(a => a.id === at.value)
            const enabled = spec?.enabled ?? false
            return (
              <div key={at.value} style={{ marginBottom: 8, padding: '6px 12px', background: enabled ? '#f0f7ff' : '#fafafa', borderRadius: 6, border: enabled ? '1px solid #91caff' : '1px solid #f0f0f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Checkbox checked={enabled} onChange={e => toggleAnalysis(at.value, e.target.checked)} />
                  <Text strong style={{ minWidth: 180 }}>{at.label}</Text>
                  <Text type="secondary" style={{ fontSize: 12, flex: 1 }}>{at.description}</Text>
                  {enabled && (
                    <Tooltip title={spec?.config?.prompt_override ? 'Prompt customized' : 'Edit prompt instructions'}>
                      <Button size="small" type={spec?.config?.prompt_override ? 'primary' : 'default'}
                        ghost={!!spec?.config?.prompt_override}
                        icon={<EditOutlined />}
                        onClick={() => openPromptModal(at.value, at.label)}
                      >Prompt</Button>
                    </Tooltip>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {/* LLM Groups */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <Text strong>LLM Call Groups</Text>
          <Button size="small" icon={<PlusOutlined />} onClick={addGroup}>Add Group</Button>
        </div>
        <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
          Analyses in the same group are sent together in one LLM call per thread (saves tokens/cost).
          Use separate groups to assign different models — e.g. fast model for identification, powerful model for comparisons.
        </Paragraph>
        {pipelineConfig.llm_groups.map((group, gi) => {
          const enabledIds = pipelineConfig.analyses.filter(a => a.enabled).map(a => a.id)
          return (
            <Card key={group.id} size="small" style={{ marginBottom: 8, background: '#fafafa' }}
              title={<Text style={{ fontSize: 13 }}>Group {group.id}</Text>}
              extra={pipelineConfig.llm_groups.length > 1 && (
                <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removeGroup(group.id)} />
              )}
            >
              <Space wrap size={8} style={{ marginBottom: 8 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>Model:</Text>
                <Select size="small" style={{ width: 200 }} value={group.model}
                  onChange={v => updateGroup(group.id, { model: v })}
                  options={MODEL_OPTIONS}
                />
              </Space>
              <div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>Analyses in this group:</Text>
                <Select size="small" mode="multiple" style={{ width: '100%' }}
                  placeholder="Select analyses for this group"
                  value={group.analyses.filter(a => enabledIds.includes(a))}
                  onChange={selected => {
                    // Remove from other groups, assign to this group
                    const newGroups = pipelineConfig.llm_groups.map(g => {
                      if (g.id === group.id) return { ...g, analyses: selected }
                      return { ...g, analyses: g.analyses.filter(a => !selected.includes(a)) }
                    })
                    updatePipelineConfig({ llm_groups: newGroups })
                  }}
                  options={enabledIds.map(id => ({
                    value: id, label: ANALYSIS_TYPES.find(t => t.value === id)?.label || id,
                  }))}
                />
              </div>
            </Card>
          )
        })}

        {/* Prefilters */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, marginTop: 16 }}>
          <Text strong>Prefilters <Text type="secondary" style={{ fontWeight: 'normal', fontSize: 12 }}>(optional)</Text></Text>
          <Button size="small" icon={<PlusOutlined />} onClick={addPrefilter}>Add Prefilter</Button>
        </div>
        {(pipelineConfig.prefilters || []).length === 0 ? (
          <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
            No prefilters configured. Add prefilters to select threads by tag results before analysis.
            Only threads passing all prefilters will be sent to the LLM.
          </Paragraph>
        ) : (
          <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 8 }}>
            Prefilters select threads by existing tag results. Only threads passing all prefilters
            will be analyzed. Applies globally to all analysis types.
          </Paragraph>
        )}
        {(pipelineConfig.prefilters || []).map(pf => (
          <Card key={pf.id} size="small" style={{ marginBottom: 8, background: '#fffbe6', borderColor: '#ffe58f' }}
            title={<Input size="small" style={{ width: 200, fontWeight: 600 }} value={pf.name || pf.id}
              onChange={e => updatePrefilter(pf.id, { name: e.target.value })} />}
            extra={<Button size="small" danger icon={<DeleteOutlined />} onClick={() => removePrefilter(pf.id)} />}
          >
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                  Select tags — threads must match to pass this filter:
                </Text>
                <Select size="small" mode="multiple" style={{ width: '100%' }}
                  placeholder="Select one or more tags"
                  value={pf.tag_ids || []}
                  onChange={v => updatePrefilter(pf.id, { tag_ids: v })}
                  options={availableTags.map(t => ({
                    value: t.id,
                    label: `${t.name} (${t.total_matched} matched)`,
                  }))}
                />
              </div>
              <Space size={12}>
                <span>
                  <Text type="secondary" style={{ fontSize: 12 }}>Match mode: </Text>
                  <Select size="small" style={{ width: 180 }} value={pf.match_mode || 'any'}
                    onChange={v => updatePrefilter(pf.id, { match_mode: v })}
                    options={[
                      { value: 'any', label: 'Any tag (OR)' },
                      { value: 'all', label: 'All tags (AND)' },
                    ]}
                  />
                </span>
                <span>
                  <Text type="secondary" style={{ fontSize: 12 }}>Score threshold: </Text>
                  <InputNumber size="small" min={0} max={1} step={0.1}
                    style={{ width: 80 }}
                    value={pf.threshold ?? 0.5}
                    onChange={v => updatePrefilter(pf.id, { threshold: v ?? 0.5 })}
                  />
                  <Text type="secondary" style={{ fontSize: 11, marginLeft: 4 }}>
                    (threads with tag score ≥ this pass)
                  </Text>
                </span>
              </Space>
            </Space>
          </Card>
        ))}

        {/* Run Controls */}
        <Divider style={{ margin: '12px 0' }} />
        <Space wrap>
          <Tooltip title="Number of parallel LLM API calls per model group. Higher = faster analysis but may hit OpenAI rate limits. Each worker processes one thread at a time. For smaller/cheaper models: 8-16 is safe. For larger models: 4-8. Cost is the same regardless of workers — only speed changes. Default: 8.">
            <InputNumber size="small" min={1} max={20} style={{ width: 120 }}
              addonBefore="Workers" value={pipelineConfig.max_workers || 8}
              onChange={v => updatePipelineConfig({ max_workers: v || 8 })} />
          </Tooltip>
          <Button size="small" type={showPipelineLogs ? 'primary' : 'default'} ghost={showPipelineLogs}
            icon={<EyeOutlined />} onClick={() => { setShowPipelineLogs(!showPipelineLogs); if (!showPipelineLogs) fetchPipelineLogs() }}>
            {showPipelineLogs ? 'Hide Logs' : 'View Logs'}
          </Button>
        </Space>

        {/* Pipeline Progress */}
        {(pipelineRunning || pipelineStatus.state === 'done' || pipelineStatus.state === 'failed') && (
          <div style={{ marginTop: 12 }}>
            <Progress
              percent={pipelineStatus.total > 0 ? Math.round((pipelineStatus.progress / pipelineStatus.total) * 100) : 0}
              status={pipelineStatus.state === 'failed' ? 'exception' : pipelineStatus.state === 'done' ? 'success' : 'active'}
              size="small"
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {pipelineStatus.detail || pipelineStatus.state}
            </Text>
            {pipelineStatus.state === 'failed' && pipelineStatus.detail && (
              <Alert type="error" message={pipelineStatus.detail} style={{ marginTop: 8 }} showIcon size="small" />
            )}
            {pipelineStatus.state === 'done' && (
              <Alert type="success" message="Pipeline complete! Click 'Results' in Previous Runs below to view." style={{ marginTop: 8 }} showIcon />
            )}
          </div>
        )}

        {/* Pipeline Logs */}
        {showPipelineLogs && (
          <div style={{
            marginTop: 12, background: '#1e1e1e', color: '#d4d4d4', fontFamily: 'Consolas, monospace',
            fontSize: 12, padding: '8px 12px', borderRadius: 6, maxHeight: 250,
            overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.6,
          }} ref={el => { if (el) el.scrollTop = el.scrollHeight }}>
            {pipelineLogs.length === 0
              ? <span style={{ color: '#888' }}>No log output yet...</span>
              : pipelineLogs.map((line, i) => {
                  let color = '#d4d4d4'
                  if (line.includes('[ERROR]')) color = '#f44747'
                  else if (line.includes('[WARNING]')) color = '#cca700'
                  else if (line.includes('complete') || line.includes('Complete')) color = '#6a9955'
                  return <div key={i} style={{ color }}>{line}</div>
                })
            }
          </div>
        )}
      </Card>

      {/* Prompt Edit Modal */}
      <Modal
        title={`Edit Prompt — ${promptModal.label}`}
        open={promptModal.open}
        onCancel={() => setPromptModal({ open: false, specId: null, label: '' })}
        width={720}
        footer={[
          <Button key="reset" onClick={resetPromptToDefault} style={{ float: 'left' }}>
            Reset to Default
          </Button>,
          <Button key="cancel" onClick={() => setPromptModal({ open: false, specId: null, label: '' })}>
            Cancel
          </Button>,
          <Button key="save" type="primary" onClick={savePromptOverride}>
            Save Prompt
          </Button>,
        ]}
      >
        <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          Edit this prompt directly. This is the single source of truth for this analysis type.
          Changes are saved per-project and won't affect the default.
          Click "Reset to Default" to revert to auto-generated instructions.
        </Paragraph>
        <Input.TextArea
          rows={12}
          value={promptText}
          onChange={e => setPromptText(e.target.value)}
          style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
        />
        {promptModal.specId && defaultPrompts[promptModal.specId] && promptText.trim() !== defaultPrompts[promptModal.specId]?.trim() && (
          <Tag color="orange" style={{ marginTop: 8 }}>Modified from default</Tag>
        )}
        {promptModal.specId && OUTPUT_STRUCTURE_HINTS[promptModal.specId] && (
          <Collapse size="small" style={{ marginTop: 12 }} items={[{
            key: 'hint',
            label: <Text type="secondary" style={{ fontSize: 12 }}>Expected output JSON structure</Text>,
            children: (
              <pre style={{ fontSize: 11, fontFamily: 'Consolas, monospace', margin: 0,
                background: '#f5f5f5', padding: 8, borderRadius: 4, overflow: 'auto', maxHeight: 300 }}>
                {OUTPUT_STRUCTURE_HINTS[promptModal.specId]}
              </pre>
            ),
          }]} />
        )}
      </Modal>

      {/* Classic Topic Suggest Modal */}
      <Modal
        title="Suggest Topics With LLM"
        open={suggestModalOpen}
        onCancel={() => setSuggestModalOpen(false)}
        onOk={handleSuggestTopics}
        confirmLoading={suggestRunning}
        okText="Generate Topics"
      >
        <Paragraph type="secondary" style={{ fontSize: 12 }}>
          The tool will randomly sample threads, extract topics from each thread separately,
          then run a second LLM pass to merge them into a smaller final topic set.
        </Paragraph>
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <div>
            <Tooltip title="Number of random threads sent to the LLM to extract topics from. More threads = more diverse topics discovered but costs more LLM tokens. The LLM processes each thread individually, then a second pass merges the extracted topics into a consolidated list. 30-50 is usually enough for a good spread. Default: 30.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Random threads to sample ⓘ</Text>
            </Tooltip>
            <InputNumber min={1} max={500} value={suggestSampleSize}
              onChange={v => setSuggestSampleSize(v || 30)} style={{ width: 180 }} />
          </div>
          <div>
            <Tooltip title="What text from each thread the LLM sees. 'Main post' = only title + snippet (~300 chars) — fast and cheap. 'All content' = post body + comments — gives richer context but costs more tokens per thread. Use 'Main post' for a quick overview, 'All content' for nuanced topic discovery.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Content scope ⓘ</Text>
            </Tooltip>
            <Switch
              checked={suggestUseAllContent}
              onChange={setSuggestUseAllContent}
              checkedChildren="All content"
              unCheckedChildren="Main post"
            />
            <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
              {suggestUseAllContent ? 'Use post body + comments (if available)' : 'Use title + snippet only'}
            </Text>
          </div>
          <div>
            <Tooltip title="Maximum number of final topics after the LLM's consolidation pass. The LLM extracts potentially many topics from individual threads, then merges similar ones into this many top-level topics. Lower = broader categories (e.g. 5-8). Higher = more granular (e.g. 15-20). Default: 10.">
              <Text type="secondary" style={{ display: 'block', marginBottom: 4 }}>Final topic cap ⓘ</Text>
            </Tooltip>
            <InputNumber min={3} max={30} value={suggestMaxTopics}
              onChange={v => setSuggestMaxTopics(v || 10)} style={{ width: 180 }} />
          </div>
        </Space>
      </Modal>

      {/* 4. Classic Analysis (TF-IDF, Topics, Summarization) */}
      <Card title="Classic Analysis (TF-IDF, Topics, Summarization)" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
          Rule-based and statistical analysis that complements the LLM pipeline above.
          These steps use TF-IDF keyword extraction, topic classification, and hierarchical summarization.
        </Paragraph>
        <Collapse size="small" style={{ marginBottom: 12 }}>
          <Panel
            key="topic-config"
            header={<Text strong>Topic Configuration ({topics.length})</Text>}
            extra={
              <Space onClick={e => e.stopPropagation()}>
                <Button size="small" icon={<RocketOutlined />} onClick={() => setSuggestModalOpen(true)}>
                  LLM Suggest
                </Button>
                <Button size="small" icon={<PlusOutlined />} type="primary" onClick={() => setShowCreate(!showCreate)}>
                  New
                </Button>
                <input ref={csvRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleCSVUpload} />
                <Dropdown menu={{ items: topicMenuItems, onClick: handleTopicMenu }} trigger={['click']}>
                  <Button size="small" icon={<MoreOutlined />} />
                </Dropdown>
              </Space>
            }
          >
            <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
              This configuration is for classic topic discovery/classification. You can maintain manual topics,
              or generate LLM topics from a sampled set of threads via "LLM Suggest".
            </Paragraph>
            {showCreate && (
              <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}>
                <Space wrap size={8}>
                  <Input size="small" placeholder="Topic name *" value={newTopic.name} onChange={e => setNewTopic(p => ({ ...p, name: e.target.value }))} style={{ width: 180 }} />
                  <Input size="small" placeholder="Group" value={newTopic.group_name} onChange={e => setNewTopic(p => ({ ...p, group_name: e.target.value }))} style={{ width: 140 }} />
                  <Input size="small" placeholder='Rules: "keyword" AND "other"' value={newTopic.rules_json} onChange={e => setNewTopic(p => ({ ...p, rules_json: e.target.value }))} style={{ width: 260 }} />
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={handleCreateTopic}>Create</Button>
                  <Button size="small" onClick={() => setShowCreate(false)}>Cancel</Button>
                </Space>
              </Card>
            )}
            <Table dataSource={topics} columns={topicColumns} rowKey="id" size="small"
              loading={topicsLoading} pagination={{ pageSize: 10, size: 'small' }} />
          </Panel>
        </Collapse>
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 0 }}>
            Classic analysis steps (run via backend without the modular pipeline). Each step is independent and can be toggled on/off.
          </Paragraph>
          <Checkbox.Group value={steps} onChange={setSteps}
            options={[
              { label: <Tooltip title="Scores each thread's sentiment (-1 to +1) and extracts aspect-level sentiments. Uses the LLM to understand context, sarcasm, and nuance. Results feed the Sentiment page and Heatmap. Cost: 1 LLM call per thread."><span>Sentiment & Aspects ⓘ</span></Tooltip>, value: 'sentiment' },
              { label: <Tooltip title="Extracts top keywords using TF-IDF (term frequency–inverse document frequency). This is a statistical method, not LLM-based — it's free and fast. Results feed the keyword clouds and trends. No API cost."><span>TF-IDF Keywords ⓘ</span></Tooltip>, value: 'keywords' },
              { label: <Tooltip title="Discovers topic clusters from your data and classifies threads into topics. Uses LLM to group related themes. Results feed the Topics, Dimensions, and Trends pages. Cost: 1-2 LLM calls per thread."><span>Topic Discovery + Classification ⓘ</span></Tooltip>, value: 'topics' },
              { label: <Tooltip title="Generates multi-level summaries: per-thread summaries, topic-level summaries, and an overall project summary. Results feed the Insights page. Cost: 1 LLM call per thread + additional calls for roll-up summaries."><span>Hierarchical Summarization ⓘ</span></Tooltip>, value: 'summarize' },
            ]}
          />
          <Space wrap>
            <Button size="small" type={showLogs ? 'primary' : 'default'} ghost={showLogs}
              icon={<EyeOutlined />} onClick={() => { setShowLogs(!showLogs); if (!showLogs) fetchLogs() }}>
              {showLogs ? 'Hide Logs' : 'View Logs'}
            </Button>
          </Space>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>
            Each run creates an independent snapshot of results. Previous runs are preserved and can be viewed separately.
          </Paragraph>
        </Space>
      </Card>

      {/* --- Combined Run Button --- */}
      <Card size="small" style={{ marginBottom: 16, background: '#f0f5ff', borderColor: '#adc6ff' }}>
        <Space wrap align="center" style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap>
            <Tooltip title="Optional label for this analysis run. Appears in the run selector dropdown across all analysis pages. If blank, a timestamp-based ID is used. Useful for comparing e.g. 'Pre-filter vs Post-filter' or 'Full data vs Sample'. Default: (auto-generated timestamp).">
              <Input size="small" style={{ width: 200 }} placeholder="Run name (optional)"
                value={pipelineRunName || runName} onChange={e => { setPipelineRunName(e.target.value); setRunName(e.target.value) }} />
            </Tooltip>
            <Tooltip title="When ON: analyzes fetched preview data (post body + ~10 comments per thread, available after Fetch phase). When OFF (default): analyzes fully scraped posts with complete comment trees (available only after Scrape + Combine). Use preview data for quick exploratory analysis earlier in the pipeline. Results may differ from full data because preview has fewer comments. Default: OFF.">
              <Checkbox checked={usePreview} onChange={e => setUsePreview(e.target.checked)}>
                <span style={{ fontSize: 12 }}>Use preview data</span>
              </Checkbox>
            </Tooltip>
            <Tooltip title="0 = analyze ALL threads in the selected datasets. Set a positive number to analyze only a random subset. Useful for testing prompts and configuration before committing to a full (potentially expensive) run. The sample is random, so results won't be representative. Default: 0 (all threads).">
              <InputNumber size="small" min={0} step={100} style={{ width: 150 }}
                addonBefore="Sample" placeholder="0 = all"
                value={sampleSize || undefined} onChange={v => setSampleSize(v || 0)} />
            </Tooltip>
          </Space>
          <Space>
            <Button type="primary" size="large" icon={<RocketOutlined />}
              onClick={() => handleRunBoth()} loading={pipelineRunning || running}
              disabled={!selectedProject || (pipelineConfig.analyses.filter(a => a.enabled).length === 0 && steps.length === 0)}>
              {pipelineRunning || running ? 'Running...' : (sampleSize > 0 ? `Run Sample (${sampleSize})` : 'Run All Analysis')}
            </Button>
            <Dropdown menu={{ items: [
              { key: 'modular', label: 'Run Modular Pipeline Only', icon: <RocketOutlined />,
                disabled: !selectedProject || pipelineConfig.analyses.filter(a => a.enabled).length === 0,
                onClick: () => handleRunPipeline() },
              { key: 'classic', label: 'Run Classic Analysis Only', icon: <ThunderboltOutlined />,
                disabled: !selectedProject || steps.length === 0,
                onClick: handleRun },
            ]}} trigger={['click']}>
              <Button size="large" icon={<MoreOutlined />} />
            </Dropdown>
            <Tooltip title="Preview the full system prompt(s) that will be sent to the LLM">
              <Button size="large" icon={<EyeOutlined />}
                onClick={handlePreviewPipelinePrompt}
                disabled={!selectedProject || pipelineConfig.analyses.filter(a => a.enabled).length === 0}>
                Preview Prompt
              </Button>
            </Tooltip>
          </Space>
        </Space>
      </Card>

      {/* Progress Stepper */}
      {(running || status.state === 'done' || status.state === 'failed' || completedSteps.length > 0) && activeSteps.length > 0 && (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Steps size="small" current={currentStepIdx}
            status={status.state === 'failed' ? 'error' : undefined}>
            {activeSteps.map(s => {
              const isDone = completedSteps.includes(s)
              return <Steps.Step key={s} title={ANALYSIS_STEP_LABELS[s] || s}
                status={isDone && !running ? 'finish' : undefined} />
            })}
            <Steps.Step title="Done" />
          </Steps>
          {status.state === 'failed' && status.detail && (
            <Alert type="error" message={status.detail} style={{ marginTop: 8 }} showIcon />
          )}
          {status.state === 'done' && status.step === 'all' && (
            <Alert type="success" message="Analysis complete! Check the dashboard pages for results." style={{ marginTop: 8 }} showIcon />
          )}
        </Card>
      )}

      {/* Log Viewer */}
      {showLogs && (
        <Card size="small" title={<Text style={{ fontSize: 13 }}><EyeOutlined /> Analysis Logs</Text>}>
          <div style={{
            background: '#1e1e1e', color: '#d4d4d4', fontFamily: 'Consolas, monospace',
            fontSize: 12, padding: '8px 12px', borderRadius: 6, maxHeight: 350,
            overflowY: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.6,
          }} ref={el => { if (el) el.scrollTop = el.scrollHeight }}>
            {logLines.length === 0
              ? <span style={{ color: '#888' }}>No log output yet...</span>
              : logLines.map((line, i) => {
                  let color = '#d4d4d4'
                  if (line.includes('[ERROR]')) color = '#f44747'
                  else if (line.includes('[WARNING]')) color = '#cca700'
                  else if (line.includes('complete') || line.includes('Complete')) color = '#6a9955'
                  return <div key={i} style={{ color }}>{line}</div>
                })
            }
          </div>
        </Card>
      )}

      {/* 4. Previous Runs */}
      <Card title="Previous Analysis Runs" size="small" style={{ marginTop: 16 }}
        extra={<Button size="small" icon={<ReloadOutlined />} onClick={loadRuns}>Refresh</Button>}>
        {runs.length === 0 ? (
          <Text type="secondary">No analysis runs yet. Configure settings above and click "Run Analysis".</Text>
        ) : (
          <Table dataSource={runs} rowKey="id" size="small" pagination={{ pageSize: 10, size: 'small' }}
            columns={[
              { title: 'Run', dataIndex: 'name', width: 180, render: v => <Text strong>{v}</Text> },
              { title: 'Status', dataIndex: 'status', width: 90,
                render: v => <Badge status={RUN_STATUS_COLORS[v] || 'default'} text={v} /> },
              { title: 'Steps', dataIndex: 'steps', render: v => (
                <Space size={4} wrap>
                  {(v || []).map(s => <Tag key={s} size="small">{ANALYSIS_STEP_LABELS[s] || s}</Tag>)}
                </Space>
              )},
              { title: 'Started', dataIndex: 'started_at', width: 160,
                render: v => v ? new Date(v).toLocaleString() : '—' },
              { title: 'Completed', dataIndex: 'completed_at', width: 160,
                render: v => v ? new Date(v).toLocaleString() : '—' },
              { title: '', width: 220, align: 'right',
                render: (_, r) => (
                  <Space size={4} wrap>
                    {r.status === 'done' && (r.steps || []).includes('pipeline') && (
                      <Button size="small" icon={<EyeOutlined />} onClick={() => loadPipelineResults(r.id)}>
                        Results
                      </Button>
                    )}
                    {r.status === 'done' && (r.steps || []).includes('pipeline') && (
                      <Dropdown menu={{ items: [
                        { key: 'sample', label: `Sample more (${sampleSize || 500})`, icon: <PlayCircleOutlined />,
                          onClick: () => handleRunBoth({ continue_run_id: r.id, sample_size: sampleSize || 500 }) },
                        { key: 'remaining', label: 'Run remaining', icon: <PlayCircleOutlined />,
                          onClick: () => handleRunBoth({ continue_run_id: r.id, sample_size: 0 }) },
                      ]}} trigger={['click']}>
                        <Button size="small" icon={<PlayCircleOutlined />}>Continue ▾</Button>
                      </Dropdown>
                    )}
                    {r.name !== 'Legacy (pre-run)' ? (
                      <Popconfirm title="Delete this run and all its results?" onConfirm={() => deleteRun(r.id)} okButtonProps={{ danger: true }}>
                        <Button size="small" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    ) : null}
                  </Space>
                )},
            ]}
          />
        )}
      </Card>

      {/* Pipeline Results Modal */}
      <Modal
        open={resultsModalOpen}
        onCancel={() => setResultsModalOpen(false)}
        footer={null}
        width="95vw"
        style={{ top: 20 }}
        title={<Text strong>Pipeline Results — Run #{resultsRunId}</Text>}
        destroyOnClose
      >
        {pipelineResults && <PipelineResultsViewer data={pipelineResults} />}
      </Modal>

      {/* Pipeline Prompt Preview Modal */}
      <Modal
        open={pipelinePromptPreview !== null}
        onCancel={() => setPipelinePromptPreview(null)}
        footer={null}
        width={800}
        title={<Text strong>Pipeline System Prompt Preview</Text>}
        destroyOnClose
      >
        {pipelinePromptPreview && pipelinePromptPreview.length === 0 && (
          <Alert message="No enabled analyses found. Enable at least one analysis type to preview the prompt." type="warning" showIcon />
        )}
        {pipelinePromptPreview && pipelinePromptPreview.map((g, i) => (
          <div key={g.group_id} style={{ marginBottom: i < pipelinePromptPreview.length - 1 ? 24 : 0 }}>
            <Space style={{ marginBottom: 8 }}>
              <Tag color="blue">Group {g.group_id}</Tag>
              <Tag>{g.model}</Tag>
              <Text type="secondary" style={{ fontSize: 12 }}>Analyses: {g.analyses.join(', ')}</Text>
            </Space>
            <pre style={{
              background: '#f5f5f5', padding: 16, borderRadius: 6,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              fontFamily: 'Consolas, monospace', fontSize: 12,
              maxHeight: '60vh', overflow: 'auto',
              border: '1px solid #d9d9d9',
            }}>
              {g.system_prompt}
            </pre>
          </div>
        ))}
        <Paragraph type="secondary" style={{ fontSize: 11, marginTop: 8 }}>
          This is the system prompt sent to the LLM for each thread. Each LLM group sends one combined prompt with all its analyses.
          Edit individual analysis prompts, prompt libraries, or analysis guidance to change the combined result.
        </Paragraph>
      </Modal>
    </div>
  )
}

// =====================================================
// Tags Tab
// =====================================================
function TagsTab({ selectedProject, jobs = [] }) {
  const { models: MODEL_OPTIONS } = useAvailableModels('gpt-5.4-mini')
  const [tags, setTags] = useState([])
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editTag, setEditTag] = useState(null) // tag object being edited, or null
  const [form] = Form.useForm()
  const [resultsModal, setResultsModal] = useState(null) // {tag_id, name}
  const [results, setResults] = useState({ items: [], total: 0 })
  const [resultsPage, setResultsPage] = useState(1)
  const [resultsFilter, setResultsFilter] = useState('all')
  const [scoreDist, setScoreDist] = useState(null) // { buckets, total, samples }
  const [promptPreview, setPromptPreview] = useState(null) // string or null
  const progressPoll = useRef(null)
  const [tagWorkers, setTagWorkers] = useState(() => {
    const saved = sessionStorage.getItem('tag_workers')
    return saved ? parseInt(saved, 10) || 8 : 8
  })

  // Persist dataset selection in sessionStorage so it survives tab switches
  const [selectedJobIds, setSelectedJobIds] = useState(() => {
    try {
      const saved = sessionStorage.getItem(`tag_job_ids_${selectedProject}`)
      return saved ? JSON.parse(saved) : []
    } catch { return [] }
  })
  const handleJobIdsChange = (val) => {
    setSelectedJobIds(val)
    sessionStorage.setItem(`tag_job_ids_${selectedProject}`, JSON.stringify(val))
  }
  const handleWorkersChange = (val) => {
    const v = Math.max(1, Math.min(64, val || 8))
    setTagWorkers(v)
    sessionStorage.setItem('tag_workers', String(v))
  }

  const loadTags = useCallback(async () => {
    if (!selectedProject) return
    setLoading(true)
    try {
      const res = await api.get(`/tags/${selectedProject}`)
      const freshTags = res.data
      // Check progress for all tags and restore any running state
      const withProgress = await Promise.all(freshTags.map(async (t) => {
        try {
          const pRes = await api.get(`/tags/${selectedProject}/${t.id}/progress`)
          const p = pRes.data
          if (p && p.state === 'running') return { ...t, _progress: p }
        } catch { /* ignore */ }
        return t
      }))
      setTags(withProgress)
      // If any tag is running, start polling
      const runningTag = withProgress.find(t => t._progress?.state === 'running')
      if (runningTag && !progressPoll.current) {
        progressPoll.current = setInterval(async () => {
          try {
            const pRes = await api.get(`/tags/${selectedProject}/${runningTag.id}/progress`)
            const p = pRes.data
            setTags(prev => prev.map(t => t.id === runningTag.id ? { ...t, _progress: p } : t))
            if (p.state === 'done' || p.state === 'failed') {
              clearInterval(progressPoll.current)
              progressPoll.current = null
              if (p.state === 'done') message.success(`Tagging complete: ${p.matched} matched of ${p.total}`)
              else message.error('Tagging failed')
              loadTags()
            }
          } catch { /* ignore */ }
        }, 1500)
      }
    } catch { /* ignore */ }
    setLoading(false)
  }, [selectedProject])

  useEffect(() => { loadTags() }, [loadTags])
  useEffect(() => { return () => { if (progressPoll.current) clearInterval(progressPoll.current) } }, [])
  // Restore persisted dataset selection when project changes
  useEffect(() => {
    if (!selectedProject) return
    try {
      const saved = sessionStorage.getItem(`tag_job_ids_${selectedProject}`)
      setSelectedJobIds(saved ? JSON.parse(saved) : [])
    } catch { setSelectedJobIds([]) }
  }, [selectedProject])

  const handleCreate = async (values) => {
    try {
      let config = values.config || ''
      let keyword_config = values.keyword_config || ''
      if (values.method === 'keyword' && config && !config.startsWith('[')) {
        config = JSON.stringify(config.split(',').map(k => k.trim()).filter(Boolean))
      }
      if (['prescreen', 'supplemental', 'both'].includes(values.method) && keyword_config && !keyword_config.startsWith('[')) {
        keyword_config = JSON.stringify(keyword_config.split(',').map(k => k.trim()).filter(Boolean))
      }
      await api.post(`/tags/${selectedProject}`, { ...values, config, keyword_config })
      message.success(`Tag "${values.name}" created`)
      form.resetFields()
      setCreating(false)
      loadTags()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to create tag')
    }
  }

  const handleUpdate = async (values) => {
    if (!editTag) return
    try {
      let config = values.config || ''
      let keyword_config = values.keyword_config || ''
      if (values.method === 'keyword' && config && !config.startsWith('[')) {
        config = JSON.stringify(config.split(',').map(k => k.trim()).filter(Boolean))
      }
      if (['prescreen', 'supplemental', 'both'].includes(values.method) && keyword_config && !keyword_config.startsWith('[')) {
        keyword_config = JSON.stringify(keyword_config.split(',').map(k => k.trim()).filter(Boolean))
      }
      await api.put(`/tags/${selectedProject}/${editTag.id}`, { ...values, config, keyword_config })
      message.success('Tag updated')
      setEditTag(null)
      loadTags()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to update tag')
    }
  }

  const handleDelete = async (tagId) => {
    try {
      await api.delete(`/tags/${selectedProject}/${tagId}`)
      message.success('Tag deleted')
      loadTags()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to delete')
    }
  }

  const handleRun = async (tagId, mode = 'full') => {
    if (selectedJobIds.length === 0) { message.warning('Select at least one dataset'); return }
    try {
      await api.post(`/tags/${selectedProject}/${tagId}/run`, null, {
        params: { mode, job_ids: selectedJobIds.join(','), max_workers: tagWorkers }
      })
      message.info(`Tagging started (${mode})...`)
      // Start polling progress
      if (progressPoll.current) clearInterval(progressPoll.current)
      progressPoll.current = setInterval(async () => {
        try {
          const res = await api.get(`/tags/${selectedProject}/${tagId}/progress`)
          const p = res.data
          // Update tag in-place with progress
          setTags(prev => prev.map(t => t.id === tagId ? { ...t, _progress: p } : t))
          if (p.state === 'done' || p.state === 'failed') {
            clearInterval(progressPoll.current)
            progressPoll.current = null
            if (p.state === 'done') message.success(`Tagging complete: ${p.matched} matched of ${p.total}`)
            else message.error('Tagging failed')
            loadTags()
          }
        } catch { /* ignore */ }
      }, 1500)
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start tagging')
    }
  }

  const handleRunDetached = async (tagId, mode = 'full') => {
    if (selectedJobIds.length === 0) { message.warning('Select at least one dataset'); return }
    try {
      await api.post(`/tags/${selectedProject}/${tagId}/run-detached`, null, {
        params: { mode, job_ids: selectedJobIds.join(','), max_workers: tagWorkers }
      })
      message.success(`Detached tagging launched (${mode})`)
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to launch detached tagging')
    }
  }

  const handleTransferToCombined = async (tagId) => {
    try {
      const res = await api.post(`/tags/${selectedProject}/${tagId}/transfer-to-combined`)
      message.info(`Transfer started: ${res.data.detail || 'processing...'}`)
      // Start polling progress
      if (progressPoll.current) clearInterval(progressPoll.current)
      progressPoll.current = setInterval(async () => {
        try {
          const r = await api.get(`/tags/${selectedProject}/${tagId}/progress`)
          const p = r.data
          setTags(prev => prev.map(t => t.id === tagId ? { ...t, _progress: p } : t))
          if (p.state === 'done' || p.state === 'failed') {
            clearInterval(progressPoll.current)
            progressPoll.current = null
            if (p.state === 'done') message.success(`Transfer complete: ${p.matched} matched of ${p.total}`)
            else message.error('Transfer failed')
            loadTags()
          }
        } catch { /* ignore */ }
      }, 1500)
    } catch (err) {
      message.error(err.response?.data?.detail || 'Failed to start transfer')
    }
  }

  const loadResults = async (tagId, tagName, page = 1, filter = 'all') => {
    try {
      const res = await api.get(`/tags/${selectedProject}/${tagId}/results`, {
        params: { page, page_size: 50, filter }
      })
      setResults(res.data)
      setResultsPage(page)
      setResultsFilter(filter)
      setResultsModal({ tag_id: tagId, name: tagName })
      // Also load score distribution
      try {
        const distRes = await api.get(`/tags/${selectedProject}/${tagId}/score-distribution`)
        setScoreDist(distRes.data)
      } catch { setScoreDist(null) }
    } catch (err) {
      message.error('Failed to load results')
    }
  }

  const previewPrompt = async () => {
    const userPrompt = form.getFieldValue('config') || ''
    try {
      const res = await api.post(`/tags/${selectedProject}/preview-prompt`, { prompt: userPrompt })
      setPromptPreview(res.data.system_prompt)
    } catch {
      message.error('Failed to preview prompt')
    }
  }

  if (!selectedProject) return <Alert message="Select a project first" type="info" showIcon />

  const jobOptions = jobs.map(j => {
    const cfg = j.config || {}
    const subs = cfg.subreddits?.filter(Boolean) || []
    const parts = []
    if (subs.length > 0) parts.push(`r/${subs.slice(0, 2).join(', r/')}${subs.length > 2 ? ` +${subs.length - 2}` : ''}`)
    const label = parts.length > 0 ? `${j.id.slice(0, 8)} — ${parts.join(' · ')}` : `${j.id.slice(0, 8)} — ${j.source_type}`
    return { value: j.id, label }
  })

  return (
    <div>
      <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Tooltip title="Select which datasets (scrape jobs) to scope tagging to. Tags are run against threads from these datasets only. If you select multiple datasets, threads from ALL selected datasets are processed. Must select at least one dataset before running tags.">
          <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>Datasets ⓘ:</Text>
        </Tooltip>
        <Select
          mode="multiple"
          size="small"
          style={{ minWidth: 300, maxWidth: 600 }}
          value={selectedJobIds}
          onChange={handleJobIdsChange}
          options={jobOptions}
          placeholder="Select dataset(s)..."
          maxTagCount={2}
        />
        <Tooltip title="Number of parallel LLM API calls when running tags. Higher = faster but costs burst through your OpenAI rate limits faster. For keyword-only tags, this controls parallel text processing. Has no effect on API cost, only speed. Saved in session. Default: 8.">
          <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap', marginLeft: 8 }}>Workers ⓘ:</Text>
        </Tooltip>
        <InputNumber
          size="small"
          min={1} max={64}
          value={tagWorkers}
          onChange={handleWorkersChange}
          style={{ width: 65 }}
        />
        {selectedJobIds.length === 0 && <Text type="warning" style={{ fontSize: 11 }}>Select at least one dataset to run tags</Text>}
      </div>
      <Card size="small" style={{ marginBottom: 16 }}
        title="Thread Tags"
        extra={
          <Space size={8}>
            <Button size="small" icon={<ReloadOutlined />} onClick={loadTags}
              loading={loading}>
              Refresh
            </Button>
            <Button type="primary" size="small" icon={<PlusOutlined />}
              onClick={() => { setCreating(true); form.resetFields() }}>
              New Tag
            </Button>
          </Space>
        }
      >
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 12 }}>
          Define named tags to classify threads. Tags can use LLM prompts or keyword matching.
          A thread can have multiple tags. Use tags to filter which threads get analyzed.
        </Paragraph>

        {/* Tag list */}
        {loading ? <Text type="secondary">Loading...</Text> : (
          <Table dataSource={tags} rowKey="id" size="small" pagination={false}
            columns={[
              { title: 'Name', dataIndex: 'name', width: 150,
                render: v => <Text strong>{v}</Text> },
              { title: 'Method', dataIndex: 'method', width: 110,
                render: v => {
                  const colors = { llm: 'blue', keyword: 'green', prescreen: 'purple', supplemental: 'orange', both: 'cyan' }
                  const labels = { llm: 'LLM', keyword: 'KEYWORD', prescreen: 'PRE-SCREEN', supplemental: 'SUPPLEMENT', both: 'BOTH' }
                  return <Tag color={colors[v] || 'default'}>{labels[v] || v?.toUpperCase()}</Tag>
                } },
              { title: 'Source', dataIndex: 'data_source', width: 90,
                render: v => <Tag color={(v || 'combined') === 'fetched' ? 'orange' : 'default'}>{(v || 'combined').charAt(0).toUpperCase() + (v || 'combined').slice(1)}</Tag> },
              { title: 'Model', dataIndex: 'model', width: 130,
                render: (v, r) => ['llm', 'prescreen', 'supplemental', 'both'].includes(r.method) ? <Text style={{ fontSize: 11 }}>{v}</Text> : '—' },
              { title: 'Tagged', dataIndex: 'total_tagged', width: 80, align: 'center' },
              { title: 'Matched', dataIndex: 'total_matched', width: 80, align: 'center',
                render: (v, r) => r.total_tagged > 0
                  ? <Text strong style={{ color: '#52c41a' }}>{v} <Text type="secondary" style={{ fontSize: 11 }}>({Math.round(v / r.total_tagged * 100)}%)</Text></Text>
                  : '—'
              },
              { title: 'Progress', width: 150, render: (_, r) => {
                const p = r._progress
                if (!p || p.state === 'idle' || p.state === 'done') return null
                if (p.state === 'running') return (
                  <Progress size="small" percent={Math.round(p.done / Math.max(p.total, 1) * 100)}
                    format={() => `${p.done}/${p.total}`} />
                )
                if (p.state === 'failed') return <Tag color="red">Failed</Tag>
                return null
              }},
              { title: '', width: 310, align: 'right', render: (_, r) => (
                <Space size={4}>
                  {r.total_tagged > 0 ? (
                    <Dropdown menu={{ items: [
                      { key: 'full', label: 'Re-run (full)', icon: <PlayCircleOutlined />, onClick: () => handleRun(r.id, 'full') },
                      { key: 'continue', label: 'Continue (skip tagged)', icon: <PlayCircleOutlined />, onClick: () => handleRun(r.id, 'continue') },
                    ]}} trigger={['click']}>
                      <Button size="small" icon={<PlayCircleOutlined />}
                        loading={r._progress?.state === 'running'}>
                        Run ▾
                      </Button>
                    </Dropdown>
                  ) : (
                    <Button size="small" onClick={() => handleRun(r.id)} icon={<PlayCircleOutlined />}
                      loading={r._progress?.state === 'running'}>
                      Run
                    </Button>
                  )}
                  {r.total_tagged > 0 ? (
                    <Dropdown menu={{ items: [
                      { key: 'full', label: 'Detached (full)', icon: <RocketOutlined />, onClick: () => handleRunDetached(r.id, 'full') },
                      { key: 'continue', label: 'Detached (continue)', icon: <RocketOutlined />, onClick: () => handleRunDetached(r.id, 'continue') },
                    ]}} trigger={['click']}>
                      <Tooltip title="Run in detached console window">
                        <Button size="small" icon={<RocketOutlined />}>▾</Button>
                      </Tooltip>
                    </Dropdown>
                  ) : (
                    <Tooltip title="Run in detached console window">
                      <Button size="small" onClick={() => handleRunDetached(r.id)} icon={<RocketOutlined />} />
                    </Tooltip>
                  )}
                  {r.total_tagged > 0 && (
                    <Button size="small" icon={<EyeOutlined />}
                      onClick={() => loadResults(r.id, r.name)}>
                      Results
                    </Button>
                  )}
                  {(r.data_source || 'combined') === 'fetched' && r.total_tagged > 0 && (
                    <Popconfirm
                      title="Transfer tag results to Combined?"
                      description="Reuses results for fully-fetched threads; re-runs LLM for threads with new content."
                      onConfirm={() => handleTransferToCombined(r.id)}
                    >
                      <Tooltip title="Transfer fetched tag results to combined (DB) threads">
                        <Button size="small" icon={<ExportOutlined />} />
                      </Tooltip>
                    </Popconfirm>
                  )}
                  <Button size="small" icon={<EditOutlined />}
                    onClick={() => setEditTag(r)} />
                  <Popconfirm title="Delete this tag and all its results?" onConfirm={() => handleDelete(r.id)}
                    okButtonProps={{ danger: true }}>
                    <Button size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Space>
              )},
            ]}
          />
        )}
      </Card>

      {/* Create / Edit drawer */}
      <Drawer
        title={editTag ? `Edit Tag: ${editTag.name}` : 'New Tag'}
        open={creating || !!editTag}
        onClose={() => { setCreating(false); setEditTag(null) }}
        width={480}
        extra={
          <Button type="primary" onClick={() => form.submit()}>
            {editTag ? 'Update' : 'Create'}
          </Button>
        }
      >
        <Form form={form} layout="vertical"
          initialValues={editTag || { method: 'llm', model: MODEL_OPTIONS[0]?.value || '', data_source: 'combined',
            max_body_chars: 3000, max_comments: 30, max_comment_chars: 300, max_total_chars: 9000 }}
          onFinish={editTag ? handleUpdate : handleCreate}
          key={editTag?.id || 'new'}
        >
          <Form.Item name="name" label="Tag Name" rules={[{ required: true }]}>
            <Input placeholder="e.g. mentions_wells_fargo, mobile_banking, competitor_comparison" />
          </Form.Item>
          <Form.Item name="data_source" label="Data Source"
            tooltip="Where thread content is read from. 'Combined (DB)' = reads from RawPost rows in the database, only available AFTER the Combine pipeline phase. 'Fetched (staging JSONL)' = reads from staging/fetched.jsonl files, available earlier (after Fetch phase). Use 'Fetched' if you want to tag threads before running the full pipeline. Use 'Combined' for production tagging on final data. Default: Combined.">
            <Select options={[
              { value: 'combined', label: 'Combined (DB)' },
              { value: 'fetched', label: 'Fetched (staging JSONL)' },
            ]} />
          </Form.Item>
          <Form.Item name="method" label="Method"
            tooltip="How threads are classified. 'LLM Only' = sends text to GPT model (most accurate, costs API tokens). 'Keyword/Regex' = pattern matching only (free, instant). 'Pre-screen' = regex first, then LLM only on regex-positive threads (saves tokens). 'Supplemental' = regex first, auto-keep positives, LLM reviews only regex-negatives (catches what regex missed). 'Both' = regex AND LLM must both agree (most restrictive). Default: LLM Only.">
            <Select options={[
              { value: 'llm', label: 'LLM Only' },
              { value: 'keyword', label: 'Keyword/Regex Only' },
              { value: 'prescreen', label: 'Pre-screen (regex → LLM on positives)' },
              { value: 'supplemental', label: 'Supplemental (regex → LLM on negatives)' },
              { value: 'both', label: 'Both (regex AND LLM must agree)' },
            ]} />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.method !== cur.method}>
            {({ getFieldValue }) => {
              const method = getFieldValue('method')
              const needsLLM = ['llm', 'prescreen', 'supplemental', 'both'].includes(method)
              const needsKeywords = ['keyword', 'prescreen', 'supplemental', 'both'].includes(method)
              const isHybrid = ['prescreen', 'supplemental', 'both'].includes(method)
              return (
                <>
                  {isHybrid && (
                    <Alert type="info" showIcon style={{ marginBottom: 12, fontSize: 12 }}
                      message={
                        method === 'prescreen'  ? 'Regex runs first. Only regex-positive threads are sent to LLM for final scoring.'
                        : method === 'supplemental' ? 'Regex runs first. Regex-positive threads auto-kept. Regex-negative threads get a second chance via LLM.'
                        : 'Both regex AND LLM must agree for a thread to match.'
                      }
                    />
                  )}
                  {needsKeywords && (
                    <Form.Item name={isHybrid ? "keyword_config" : "config"}
                      label={isHybrid ? "Keywords / Regex" : "Keywords"}
                      tooltip="Comma-separated keywords or phrases. A thread matches if any keyword appears in its full text (title + body + comments)."
                      rules={[{ required: true }]}>
                      <Input.TextArea rows={3} placeholder="wells fargo, WF, wellsfargo, well's fargo"
                        style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} />
                    </Form.Item>
                  )}
                  {needsLLM && (
                    <>
                      <Form.Item name="config" label="LLM Prompt"
                        tooltip="Describe what this tag should match. The LLM will see each thread's title, body, comments, and subreddit."
                        rules={[{ required: true }]}>
                        <Input.TextArea rows={6} placeholder={
                          'Determine if this Reddit thread discusses or mentions Wells Fargo banking services, products, or customer experiences.\n\nMatch if the thread contains discussion about Wells Fargo in any context — complaints, praise, comparisons, questions, etc.'
                        } style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} />
                      </Form.Item>
                      <Form.Item name="model" label="Model"
                        tooltip="The LLM deployment used for tagging. Smaller/cheaper models are faster for simple classification. Larger models offer better reasoning on nuanced prompts. All models see the same assembled thread text (limited by the Thread Text Parameters below). Choose the cheapest model that suits your prompt.">
                        <Select options={MODEL_OPTIONS} />
                      </Form.Item>
                      <Button size="small" icon={<EyeOutlined />} onClick={previewPrompt}
                        style={{ marginBottom: 12 }}>
                        Preview Full Prompt
                      </Button>
                    </>
                  )}
                </>
              )
            }}
          </Form.Item>
          <Collapse size="small" style={{ marginBottom: 12 }} items={[{
            key: 'text_params',
            label: <Text type="secondary" style={{ fontSize: 12 }}>Thread Text Parameters</Text>,
            children: (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 16px' }}>
                <Form.Item name="max_body_chars" label="Max body chars" style={{ marginBottom: 4 }}
                  tooltip="Maximum characters from the post body to include in the text sent to LLM/regex. Post bodies longer than this are truncated. The post title is always included in full. Does NOT affect the actual stored data — only the text used for tag evaluation. Default: 3000 (~750 words).">
                  <InputNumber min={100} max={50000} style={{ width: '100%' }} />
                </Form.Item>
                <Form.Item name="max_comments" label="Max comments" style={{ marginBottom: 4 }}
                  tooltip="Maximum number of comments included in the thread text. Comments are sorted by score (most-upvoted first). Setting this to 0 means ONLY the post body is evaluated, comments are ignored. More comments = more context for the LLM but more tokens consumed. Default: 30.">
                  <InputNumber min={0} max={500} style={{ width: '100%' }} />
                </Form.Item>
                <Form.Item name="max_comment_chars" label="Max chars/comment" style={{ marginBottom: 4 }}
                  tooltip="Maximum characters per individual comment. Long comments are truncated to this length. This is applied PER comment before the total limit. Default: 300 (~75 words per comment).">
                  <InputNumber min={50} max={5000} style={{ width: '100%' }} />
                </Form.Item>
                <Form.Item name="max_total_chars" label="Max total chars" style={{ marginBottom: 4 }}
                  tooltip="Hard ceiling on the total assembled text (title + body + all comments combined). Even if individual limits allow more, the total is capped here. This directly controls token count sent to the LLM. At ~4 chars/token, 9000 chars ≈ 2250 tokens per thread. Higher values give more context but cost more. Default: 9000.">
                  <InputNumber min={500} max={100000} style={{ width: '100%' }} />
                </Form.Item>
              </div>
            ),
          }]} />
        </Form>
      </Drawer>

      {/* Prompt Preview modal */}
      <Modal
        open={promptPreview !== null}
        onCancel={() => setPromptPreview(null)}
        footer={null}
        width={700}
        title={<Text strong>Full System Prompt (sent to LLM)</Text>}
        destroyOnClose
      >
        <pre style={{
          background: '#f5f5f5', padding: 16, borderRadius: 6,
          whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          fontFamily: 'Consolas, monospace', fontSize: 12,
          maxHeight: '70vh', overflow: 'auto',
          border: '1px solid #d9d9d9',
        }}>
          {promptPreview}
        </pre>
        <Paragraph type="secondary" style={{ fontSize: 11, marginTop: 8 }}>
          Your prompt is shown at the top. The system instructions below it are added automatically.
          Adjust your prompt in the edit form to change the combined result.
        </Paragraph>
      </Modal>

      {/* Results modal */}
      <Modal
        open={!!resultsModal}
        onCancel={() => { setResultsModal(null); setScoreDist(null) }}
        footer={null}
        width="80vw"
        style={{ top: 20 }}
        title={<Text strong>Tag Results: {resultsModal?.name}</Text>}
        destroyOnClose
      >
        {/* Score Distribution */}
        {scoreDist && scoreDist.buckets && scoreDist.buckets.length > 0 && (
          <div style={{ marginBottom: 16, padding: '12px 16px', background: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
            <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
              Score Distribution ({scoreDist.total} threads)
            </Text>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 80 }}>
              {scoreDist.buckets.map((b, i) => {
                const maxCount = Math.max(...scoreDist.buckets.map(x => x.count), 1)
                const height = Math.max(2, (b.count / maxCount) * 70)
                const isGreen = b.min >= 0.5
                return (
                  <Tooltip key={i} title={`Score ${b.min.toFixed(1)}: ${b.count} threads`}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}>
                      <Text style={{ fontSize: 9, color: '#999' }}>{b.count > 0 ? b.count : ''}</Text>
                      <div style={{
                        width: '100%', height, maxWidth: 40,
                        background: isGreen ? '#52c41a' : '#ff4d4f',
                        borderRadius: '2px 2px 0 0',
                        opacity: b.count > 0 ? 0.8 : 0.2,
                      }} />
                      <Text style={{ fontSize: 9, color: '#999' }}>{b.min.toFixed(1)}</Text>
                    </div>
                  </Tooltip>
                )
              })}
            </div>
            {scoreDist.samples && scoreDist.samples.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: '#666' }}>
                  Sample posts at different score levels
                </summary>
                <div style={{ marginTop: 4, maxHeight: 200, overflow: 'auto' }}>
                  {scoreDist.samples.map((s, i) => (
                    <div key={i} style={{ fontSize: 11, padding: '2px 0', borderBottom: '1px solid #f5f5f5' }}>
                      <Tag color={s.score >= 0.5 ? 'green' : 'red'} style={{ fontSize: 10 }}>{s.score.toFixed(1)}</Tag>
                      {s.subreddit && <Text type="secondary" style={{ fontSize: 10 }}>r/{s.subreddit} · </Text>}
                      <a href={s.source_url} target="_blank" rel="noopener noreferrer">{s.title || s.source_url}</a>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
        <Space style={{ marginBottom: 12 }}>
          <Select size="small" value={resultsFilter} onChange={f => loadResults(resultsModal.tag_id, resultsModal.name, 1, f)}
            options={[
              { value: 'all', label: 'All threads' },
              { value: 'matched', label: 'Yes (1.0)' },
              { value: 'uncertain', label: 'Uncertain (0.5)' },
              { value: 'unmatched', label: 'No (0.0)' },
            ]} style={{ width: 160 }} />
          <Text type="secondary" style={{ fontSize: 12 }}>{results.total} threads</Text>
        </Space>
        {/* Bulk resolve uncertain bar */}
        {(() => {
          const uncertainBucket = scoreDist?.buckets?.find(b => b.score === 0.5)
          const uncertainCount = uncertainBucket?.count || 0
          if (uncertainCount === 0) return null
          return (
            <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6, display: 'flex', alignItems: 'center', gap: 12 }}>
              <Text style={{ fontSize: 13 }}><strong>{uncertainCount}</strong> uncertain items remaining</Text>
              <Button size="small" type="primary"
                onClick={async () => {
                  await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/resolve-uncertain`, { score: 1 })
                  message.success(`Resolved ${uncertainCount} uncertain → Yes`)
                  loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                }}>Treat all as Yes</Button>
              <Button size="small" danger
                onClick={async () => {
                  await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/resolve-uncertain`, { score: 0 })
                  message.success(`Resolved ${uncertainCount} uncertain → No`)
                  loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                }}>Treat all as No</Button>
            </div>
          )
        })()}
        {resultsFilter === 'uncertain' && results.items?.length > 0 && (
          <Space size={4} style={{ marginBottom: 8 }}>
            <Button size="small" type="primary"
              onClick={async () => {
                const ids = results.items.filter(r => !r.reviewed).map(r => r.id)
                if (!ids.length) { message.info('All items on this page already reviewed'); return }
                await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids, score: 1 })
                message.success(`Marked ${ids.length} as Yes`)
                loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
              }}>
              Mark page Yes
            </Button>
            <Button size="small" danger
              onClick={async () => {
                const ids = results.items.filter(r => !r.reviewed).map(r => r.id)
                if (!ids.length) { message.info('All items on this page already reviewed'); return }
                await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids, score: 0 })
                message.success(`Marked ${ids.length} as No`)
                loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
              }}>
              Mark page No
            </Button>
          </Space>
        )}
        <Table dataSource={results.items} rowKey="id" size="small"
          pagination={{
            current: resultsPage, pageSize: 50, total: results.total,
            onChange: p => loadResults(resultsModal.tag_id, resultsModal.name, p, resultsFilter),
            size: 'small',
          }}
          columns={[
            { title: 'Thread', dataIndex: 'title', ellipsis: true,
              render: (v, r) => <a href={r.source_url} target="_blank" rel="noopener noreferrer">{v || r.source_url}</a> },
            { title: 'Subreddit', dataIndex: 'subreddit', width: 140 },
            { title: 'Score', dataIndex: 'score', width: 160, align: 'center',
              render: (v, r) => {
                if (v === 0.5 && !r.reviewed) {
                  return (
                    <Space size={4}>
                      <Tag color="orange" style={{ margin: 0 }}>?</Tag>
                      <Button size="small" type="primary" style={{ fontSize: 11, padding: '0 8px', height: 22 }}
                        onClick={async () => {
                          await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids: [r.id], score: 1 })
                          loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                        }}>Yes</Button>
                      <Button size="small" danger style={{ fontSize: 11, padding: '0 8px', height: 22 }}
                        onClick={async () => {
                          await api.post(`/tags/${selectedProject}/${resultsModal.tag_id}/review`, { ids: [r.id], score: 0 })
                          loadResults(resultsModal.tag_id, resultsModal.name, resultsPage, resultsFilter)
                        }}>No</Button>
                    </Space>
                  )
                }
                const label = v >= 1.0 ? 'Yes' : v <= 0.0 ? 'No' : 'Uncertain'
                return <Tag color={v >= 1.0 ? 'green' : v <= 0.0 ? 'red' : 'orange'}>{label}</Tag>
              }
            },
            { title: 'Reviewed', dataIndex: 'reviewed', width: 80, align: 'center',
              render: v => v ? <Tag color="blue">Human</Tag> : <Tag>LLM</Tag> },
          ]}
        />
      </Modal>
    </div>
  )
}

// =====================================================
// Meta-Analysis Tab
// =====================================================
function MetaAnalysisConfigTab({ selectedProject, contextProjectId, contextRunId }) {
  const [runs, setRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryResult, setSummaryResult] = useState(null)
  const [compLoading, setCompLoading] = useState(false)
  const [compResult, setCompResult] = useState(null)
  const [dateLoading, setDateLoading] = useState(false)
  const [dateResult, setDateResult] = useState(null)

  // Tag consolidation — 4-step flow
  const [freqLoading, setFreqLoading] = useState(false)
  const [freqResult, setFreqResult] = useState(null)
  const [consolidateLoading, setConsolidateLoading] = useState(false)
  const [consolidateResult, setConsolidateResult] = useState(null)
  const [targetCategories, setTargetCategories] = useState(15)
  const [mapLoading, setMapLoading] = useState(false)
  const [mapResult, setMapResult] = useState(null)
  const mapPollRef = useRef(null)
  const [applyLoading, setApplyLoading] = useState(false)
  const [applyResult, setApplyResult] = useState(null)
  const [kwLoading, setKwLoading] = useState(false)
  const [kwResult, setKwResult] = useState(null)

  // LLM model & workers for meta-analysis
  const { raw: fetchedModels, defaultModel: defaultMetaModel } = useAvailableModels()
  const [metaModel, setMetaModel] = useState(null)
  const [metaWorkers, setMetaWorkers] = useState(6)
  const availableModels = fetchedModels.length ? fetchedModels : []

  // Sentiment clustering
  const [clusterLoading, setClusterLoading] = useState(false)
  const [clusterResult, setClusterResult] = useState(null)
  const [clusterMaxItems, setClusterMaxItems] = useState(400)

  // Co-mention pair comparison
  const [pairLoading, setPairLoading] = useState(false)
  const [pairResult, setPairResult] = useState(null)
  const [pairMaxContexts, setPairMaxContexts] = useState(400)
  const [pairMinComentions, setPairMinComentions] = useState(1)
  const [pairTargetOnly, setPairTargetOnly] = useState(false)

  // Dimension cell meta-analysis
  const [dimCellLoading, setDimCellLoading] = useState(false)
  const [dimCellResult, setDimCellResult] = useState(null)
  const [dimCellTargetOnly, setDimCellTargetOnly] = useState(false)

  // Dimension cell tags meta-analysis
  const [dimTagsLoading, setDimTagsLoading] = useState(false)
  const [dimTagsResult, setDimTagsResult] = useState(null)

  // Dimension name consolidation
  const [dimConsolLoading, setDimConsolLoading] = useState(false)
  const [dimConsolResult, setDimConsolResult] = useState(null)
  const [dimConsolApplyLoading, setDimConsolApplyLoading] = useState(false)
  const [dimCanonicalInput, setDimCanonicalInput] = useState('Onboarding, Servicing, Retention and Value')

  // Entity name consolidation — 4-step flow
  const [entFreqLoading, setEntFreqLoading] = useState(false)
  const [entFreqResult, setEntFreqResult] = useState(null)
  const [entConsolLoading, setEntConsolLoading] = useState(false)
  const [entConsolResult, setEntConsolResult] = useState(null)
  const [entMapLoading, setEntMapLoading] = useState(false)
  const [entMapResult, setEntMapResult] = useState(null)
  const entMapPollRef = useRef(null)
  const [entApplyLoading, setEntApplyLoading] = useState(false)
  const [entApplyResult, setEntApplyResult] = useState(null)
  const [entOmitUnmapped, setEntOmitUnmapped] = useState(true)

  // Thread content index
  const [indexLoading, setIndexLoading] = useState(false)
  const [indexStatus, setIndexStatus] = useState(null)

  // Semantic map (ada embeddings + UMAP)
  const [semanticLoading, setSemanticLoading] = useState(false)
  const [semanticStatus, setSemanticStatus] = useState(null)

  // Last-run timestamps
  const [status, setStatus] = useState({})

  // Meta-analysis prompt editing
  const [metaPrompts, setMetaPrompts] = useState({})
  const [metaPromptModal, setMetaPromptModal] = useState({ open: false, metaType: '', slotKey: '', label: '' })
  const [metaPromptText, setMetaPromptText] = useState('')

  // Batch run
  const [batchSelected, setBatchSelected] = useState([])
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchProgress, setBatchProgress] = useState(null)

  // Repair scan/fix
  const [repairScan, setRepairScan] = useState(null)  // {total, ok, issues, breakdown, samples}
  const [repairLoading, setRepairLoading] = useState(false)
  const [repairFixResult, setRepairFixResult] = useState(null)  // {stats, unfixable}

  // Manual fix modal state
  const [manualFixModal, setManualFixModal] = useState({ open: false, rowId: null, loading: false })
  const [manualFixData, setManualFixData] = useState(null)  // {id, analysis_type, source_url, error, result_json, template}
  const [manualFixJson, setManualFixJson] = useState('')
  const [manualFixSaving, setManualFixSaving] = useState(false)

  // Heatmap entity scope
  const [heatmapEntityScope, setHeatmapEntityScope] = useState('all')

  // Target entity override for meta-analysis (discovered from data)
  const [metaTargetEntity, setMetaTargetEntity] = useState('')
  const [metaEntityOptions, setMetaEntityOptions] = useState([])

  const fetchStatus = useCallback((rid) => {
    if (!rid) return
    api.get('/jobs/meta-analysis/status', { params: { run_id: rid } })
      .then(r => setStatus(r.data || {}))
      .catch(() => setStatus({}))
  }, [])

  useEffect(() => {
    if (defaultMetaModel && (!metaModel || !availableModels.includes(metaModel))) {
      setMetaModel(defaultMetaModel)
    }
  }, [availableModels, defaultMetaModel, metaModel])

  useEffect(() => {
    if (!selectedProject) return
    api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
      .then(r => {
        const list = sortCompletedRuns(r.data)
        setRuns(list)
        // If same project as dashboard, use the dashboard's selected run
        if (selectedProject === contextProjectId && contextRunId && list.some(x => x.id === contextRunId)) {
          setSelectedRunId(contextRunId)
        } else if (list.length > 0) {
          setSelectedRunId(findPreferredDefaultRun(list)?.id || null)
        }
      }).catch(() => setRuns([]))
  }, [selectedProject, contextProjectId, contextRunId])

  useEffect(() => { fetchStatus(selectedRunId) }, [selectedRunId, fetchStatus])

  // Fetch entity options for target entity selector when run changes
  useEffect(() => {
    if (!selectedRunId) { setMetaEntityOptions([]); return }
    api.get('/analysis/drilldown-entities', { params: { run_id: selectedRunId, use_consolidated: true } })
      .then(r => {
        const opts = (r.data || []).map(e => e.name).filter(Boolean)
        setMetaEntityOptions(opts)
        // Auto-select project target if it exists in the options
        if (selectedProject) {
          api.get('/projects').then(pr => {
            const proj = (pr.data || []).find(p => p.id === selectedProject)
            const tc = proj?.target_company || ''
            if (tc && opts.includes(tc)) setMetaTargetEntity(tc)
          }).catch(() => {})
        }
      })
      .catch(() => setMetaEntityOptions([]))
  }, [selectedRunId, selectedProject])

  // Fetch thread index status when project changes
  useEffect(() => {
    if (!selectedProject) return
    api.get('/jobs/meta-analysis/thread-index-status', { params: { project_id: selectedProject } })
      .then(r => setIndexStatus(r.data))
      .catch(() => setIndexStatus(null))
  }, [selectedProject])

  // Fetch semantic map status when run changes
  useEffect(() => {
    if (!selectedRunId) return
    api.get('/jobs/semantic-map/status', { params: { run_id: selectedRunId } })
      .then(r => setSemanticStatus(r.data))
      .catch(() => setSemanticStatus(null))
  }, [selectedRunId])

  const runAction = async (url, setLoading, setResult) => {
    if (!selectedRunId) { message.warning('Select a run first'); return }
    setLoading(true)
    try {
      const r = await api.post(url, { project_id: selectedProject, run_id: selectedRunId })
      setResult(r.data)
      message.success('Done')
      fetchStatus(selectedRunId)
    } catch { message.error('Failed') }
    finally { setLoading(false) }
  }

  // --- Meta prompt helpers ---
  const loadMetaPrompts = useCallback(() => {
    if (!selectedProject) return
    api.get(`/jobs/meta-analysis/prompts/${selectedProject}`)
      .then(r => setMetaPrompts(r.data || {}))
      .catch(() => {})
  }, [selectedProject])

  useEffect(() => { loadMetaPrompts() }, [loadMetaPrompts])

  const openMetaPromptModal = (metaType, slotKey, label) => {
    const info = metaPrompts[metaType]?.prompts?.[slotKey]
    setMetaPromptText(info?.override || info?.active || '')
    setMetaPromptModal({ open: true, metaType, slotKey, label })
  }

  const saveMetaPrompt = async () => {
    const { metaType, slotKey } = metaPromptModal
    const defaultText = metaPrompts[metaType]?.prompts?.[slotKey]?.default || ''
    const isDefault = metaPromptText.trim() === defaultText.trim()
    // Build full overrides object
    const current = {}
    for (const [mt, info] of Object.entries(metaPrompts)) {
      for (const [sk, pinfo] of Object.entries(info.prompts || {})) {
        if (pinfo.override) {
          if (!current[mt]) current[mt] = {}
          current[mt][sk] = pinfo.override
        }
      }
    }
    if (isDefault) {
      if (current[metaType]) delete current[metaType][slotKey]
      if (current[metaType] && !Object.keys(current[metaType]).length) delete current[metaType]
    } else {
      if (!current[metaType]) current[metaType] = {}
      current[metaType][slotKey] = metaPromptText
    }
    try {
      await api.put(`/jobs/meta-analysis/prompts/${selectedProject}`, current)
      message.success('Prompt saved')
      loadMetaPrompts()
    } catch { message.error('Failed to save prompt') }
    setMetaPromptModal({ open: false, metaType: '', slotKey: '', label: '' })
  }

  const resetMetaPrompt = () => {
    const { metaType, slotKey } = metaPromptModal
    setMetaPromptText(metaPrompts[metaType]?.prompts?.[slotKey]?.default || '')
  }

  const isMetaPromptModified = (metaType, slotKey) => {
    return !!metaPrompts[metaType]?.prompts?.[slotKey]?.override
  }

  const promptEditBtn = (metaType, slotKey, label) => (
    <Tooltip title={`Edit prompt${isMetaPromptModified(metaType, slotKey) ? ' (customized)' : ''}`}>
      <Button size="small" type="text"
        icon={<EditOutlined style={isMetaPromptModified(metaType, slotKey) ? { color: '#fa8c16' } : {}} />}
        onClick={() => openMetaPromptModal(metaType, slotKey, label)} />
    </Tooltip>
  )

  // --- Prerequisite tracking — based on actual data existence (capabilities) ---
  const selectedRun = runs.find(r => r.id === selectedRunId)
  const caps = selectedRun?.capabilities || {}

  // Map meta-analysis features to required capabilities
  // Each value is a function that checks caps and returns true if the card should be enabled
  const CAPABILITY_CHECKS = {
    summarize:        (c) => (c.entity_sentiment || 0) + (c.topic_tagging || 0) + (c.dimension || 0) + (c.sentiment || 0) > 0,
    comparison:       (c) => (c.entity_sentiment || 0) > 0 || (c.pairwise_comparison || 0) > 0,
    tag_consolidation:(c) => (c.entity_sentiment || 0) > 0 || (c.topic_tagging || 0) > 0,
    keyword_cleanup:  (c) => !!c.has_keywords,
    sentiment_cluster:(c) => (c.entity_sentiment || 0) > 0,
    comention_pairs:  (c) => (c.entity_sentiment || 0) > 0 || !!c.has_post_entities,
    dimension_cells:  (c) => (c.dimension || 0) > 0,
    dimension_consolidation: (c) => (c.dimension || 0) > 0,
    heatmap_cells:    (c) => (c.entity_sentiment || 0) > 0,
    backfill_dates:   () => true,
    thread_index:     () => true,
    semantic_map:     (c) => (c.entity_sentiment || 0) > 0,
    entity_consolidation: (c) => !!c.has_post_entities || (c.entity_sentiment || 0) > 0,
  }

  // Human-readable labels for what's missing
  const CAPABILITY_LABELS = {
    summarize:        'any analysis results',
    comparison:       'entity sentiment or pairwise comparison data',
    tag_consolidation:'entity sentiment or topic tagging data',
    keyword_cleanup:  'keyword extraction data',
    sentiment_cluster:'entity sentiment data',
    comention_pairs:  'entity or post entity data',
    dimension_cells:  'dimension analysis data',
    dimension_consolidation: 'dimension analysis data',
    heatmap_cells:    'entity sentiment data',
    semantic_map:     'entity sentiment data',
    entity_consolidation: 'post entity data',
  }

  const isMetaEnabled = (cardKey) => {
    if (!selectedRunId) return false
    const check = CAPABILITY_CHECKS[cardKey]
    if (!check) return true
    return check(caps)
  }

  const missingSteps = (cardKey) => {
    if (isMetaEnabled(cardKey)) return []
    return [CAPABILITY_LABELS[cardKey] || 'required data']
  }

  // Card styling for disabled/enabled state
  const cardStyle = (cardKey, baseStyle = {}) => {
    const enabled = isMetaEnabled(cardKey)
    return enabled
      ? baseStyle
      : { ...baseStyle, opacity: 0.45, pointerEvents: 'none', filter: 'grayscale(0.5)' }
  }

  const prereqTag = (cardKey) => {
    const missing = missingSteps(cardKey)
    if (missing.length === 0) return null
    return <Tag color="red" style={{ fontSize: 10, marginLeft: 8 }}>Requires: {missing.join(', ')}</Tag>
  }

  // --- Batch run ---
  const BATCH_ITEMS = [
    { key: 'summarize', label: 'Cross-Thread Summarization', hasLLM: true },
    { key: 'comparison', label: 'Comparison Context', hasLLM: true },
    { key: 'keyword_cleanup', label: 'Keyword Cleanup', hasLLM: true },
    { key: 'sentiment_cluster', label: 'Sentiment Clustering (Polarity)', hasLLM: true },
    { key: 'sentiment_cluster_tags_post', label: 'Sentiment Clustering (Tags) — Post', hasLLM: true },
    { key: 'sentiment_cluster_tags_comment', label: 'Sentiment Clustering (Tags) — Comment', hasLLM: true },
    { key: 'sentiment_cluster_tags_all', label: 'Sentiment Clustering (Tags) — All', hasLLM: true },
    { key: 'sentiment_cluster_discovery_post', label: 'Sentiment Clustering (Discovery) — Post', hasLLM: true },
    { key: 'sentiment_cluster_discovery_comment', label: 'Sentiment Clustering (Discovery) — Comment', hasLLM: true },
    { key: 'sentiment_cluster_discovery_all', label: 'Sentiment Clustering (Discovery) — All', hasLLM: true },
    { key: 'comention_pairs_post', label: 'Co-Mention Pairs — Post', hasLLM: true },
    { key: 'comention_pairs_comment', label: 'Co-Mention Pairs — Comment', hasLLM: true },
    { key: 'comention_pairs_all', label: 'Co-Mention Pairs — All', hasLLM: true },
    { key: 'dimension_cells', label: 'Dimension Cell Summaries + Tags', hasLLM: true },
    { key: 'heatmap_cells_post', label: 'Heatmap Cell Insights — Post', hasLLM: true },
    { key: 'heatmap_cells_comment', label: 'Heatmap Cell Insights — Comment', hasLLM: true },
    { key: 'heatmap_cells_all', label: 'Heatmap Cell Insights — All', hasLLM: true },
    { key: 'thread_index', label: 'Thread Content Index', hasLLM: false },
    { key: 'semantic_map', label: 'Semantic Map (Ada Embeddings + PCA)', hasLLM: false },
    { key: 'backfill_dates', label: 'Backfill Dates', hasLLM: false },
    { key: 'entity_consolidation', label: 'Entity Name Consolidation', hasLLM: true },
  ]

  // Map batch item keys to their prereq parent key
  const batchPrereqKey = (key) => {
    if (key.startsWith('sentiment_cluster')) return 'sentiment_cluster'
    if (key.startsWith('comention_pairs')) return 'comention_pairs'
    if (key.startsWith('heatmap_cells')) return 'heatmap_cells'
    return key  // direct match for summarize, comparison, keyword_cleanup, dimension_cells, etc.
  }

  const runBatch = async () => {
    if (!selectedRunId) { message.warning('Select a run first'); return }
    if (!batchSelected.length) { message.warning('Select at least one analysis'); return }
    setBatchRunning(true)
    let completed = 0
    setBatchProgress({ total: batchSelected.length, completed: 0, current: '' })
    for (const key of batchSelected) {
      setBatchProgress(p => ({ ...p, current: BATCH_ITEMS.find(b => b.key === key)?.label || key, completed }))
      try {
        if (key === 'summarize') {
          await api.post('/jobs/meta-analysis/summarize', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'comparison') {
          await api.post('/jobs/meta-analysis/comparison-context', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'keyword_cleanup') {
          await api.post('/jobs/meta-analysis/keyword-cleanup', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'sentiment_cluster') {
          await api.post('/jobs/meta-analysis/sentiment-cluster', {
            project_id: selectedProject, run_id: selectedRunId,
            max_items: clusterMaxItems, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 300000 })
        } else if (key.startsWith('sentiment_cluster_tags_')) {
          const sl = key.replace('sentiment_cluster_tags_', '')
          await api.post('/jobs/meta-analysis/sentiment-cluster-tags', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 300000 })
        } else if (key.startsWith('sentiment_cluster_discovery_')) {
          const sl = key.replace('sentiment_cluster_discovery_', '')
          await api.post('/jobs/meta-analysis/sentiment-cluster-discovery', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, sample_size: 300, batch_size: 50,
            model: metaModel, max_workers: metaWorkers,
          }, { timeout: 600000 })
        } else if (key.startsWith('comention_pairs_')) {
          const sl = key.replace('comention_pairs_', '')
          await api.post('/jobs/meta-analysis/comention-pairs', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, max_contexts: pairMaxContexts, min_comentions: pairMinComentions,
            target_only: pairTargetOnly, target_entity: metaTargetEntity, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 300000 })
        } else if (key === 'dimension_cells') {
          await api.post('/jobs/meta-analysis/dimension-cells', {
            project_id: selectedProject, run_id: selectedRunId,
            model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly, target_entity: metaTargetEntity,
          }, { timeout: 300000 })
          await api.post('/jobs/meta-analysis/dimension-cell-tags', {
            project_id: selectedProject, run_id: selectedRunId,
            model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly, target_entity: metaTargetEntity,
          }, { timeout: 300000 })
        } else if (key.startsWith('heatmap_cells_')) {
          const sl = key.replace('heatmap_cells_', '')
          await api.post('/jobs/meta-analysis/heatmap-cells', {
            project_id: selectedProject, run_id: selectedRunId,
            source_level: sl, entity_scope: heatmapEntityScope, target_entity: metaTargetEntity, model: metaModel, max_workers: metaWorkers,
          }, { timeout: 600000 })
        } else if (key === 'thread_index') {
          await api.post('/jobs/meta-analysis/build-thread-index', { project_id: selectedProject }, { timeout: 120000 })
        } else if (key === 'semantic_map') {
          await api.post('/jobs/semantic-map/build-embeddings', {
            project_id: selectedProject, run_id: selectedRunId,
            min_abs_score: 0.5, include_comments: true, max_items: 5000,
          }, { timeout: 300000 })
          await api.post('/jobs/semantic-map/build-umap', { run_id: selectedRunId, method: 'pca' }, { timeout: 120000 })
        } else if (key === 'backfill_dates') {
          await api.post('/jobs/meta-analysis/backfill-dates', { project_id: selectedProject, run_id: selectedRunId })
        } else if (key === 'entity_consolidation') {
          // Run all 4 entity consolidation steps sequentially
          const freqR = await api.post('/jobs/meta-analysis/entity-frequency', { project_id: selectedProject, run_id: selectedRunId })
          const freq = freqR.data?.frequency || []
          if (freq.length) {
            const consolR = await api.post('/jobs/meta-analysis/entity-consolidate', { project_id: selectedProject, run_id: selectedRunId, frequency: freq })
            const canonical = consolR.data?.canonical_entities || []
            if (canonical.length) {
              await api.post('/jobs/meta-analysis/entity-map', { project_id: selectedProject, run_id: selectedRunId, frequency: freq, canonical_entities: canonical })
              // Poll until done
              let done = false
              while (!done) {
                await new Promise(r => setTimeout(r, 2000))
                const p = await api.get(`/jobs/meta-analysis/entity-map-progress/${selectedRunId}`)
                if (p.data?.state === 'done') { done = true }
              }
              await api.post('/jobs/meta-analysis/entity-apply', { project_id: selectedProject, run_id: selectedRunId, mappings: [] })
            }
          }
        }
      } catch (err) {
        message.error(`${key} failed`)
      }
      completed++
    }
    setBatchProgress(p => ({ ...p, completed, current: '' }))
    fetchStatus(selectedRunId)
    message.success(`Batch complete: ${completed}/${batchSelected.length} tasks`)
    setBatchRunning(false)
  }

  if (!selectedProject) return <Alert type="info" message="Select a project first." />

  const lastRun = (key) => {
    const ts = status[key]
    if (!ts) return null
    return <Text type="secondary" style={{ fontSize: 10 }}>Last run: {new Date(ts).toLocaleString()}</Text>
  }

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <Text type="secondary">Analysis Run:</Text>
        <Select style={{ width: 280 }} value={selectedRunId} onChange={v => {
            setSelectedRunId(v); setSummaryResult(null); setCompResult(null); setDateResult(null); setFreqResult(null); setConsolidateResult(null); setMapResult(null); setApplyResult(null); setKwResult(null); setClusterResult(null); setPairResult(null)
            setEntFreqResult(null); setEntConsolResult(null); setEntMapResult(null); setEntApplyResult(null)
            if (mapPollRef.current) { clearInterval(mapPollRef.current); mapPollRef.current = null }
            if (entMapPollRef.current) { clearInterval(entMapPollRef.current); entMapPollRef.current = null }
            // Auto-load cached consolidation state
            if (v) {
              // Ensure capabilities are fresh — refresh if empty
              const run = runs.find(r => r.id === v)
              if (!run?.capabilities || Object.keys(run.capabilities).length === 0) {
                api.post(`/jobs/analysis-runs/${v}/refresh-capabilities`).then(r => {
                  if (r.data?.capabilities) {
                    setRuns(prev => prev.map(rr => rr.id === v ? { ...rr, capabilities: r.data.capabilities } : rr))
                  }
                }).catch(() => {})
              }
              api.get(`/jobs/meta-analysis/tag-consolidation-cache/${v}`).then(r => {
                const d = r.data || {}
                if (d.frequency) setFreqResult(d.frequency)
                if (d.categories) setConsolidateResult(d.categories)
                if (d.mappings) setMapResult({ state: 'done', done: (d.mappings.mappings || []).length, total: (d.mappings.mappings || []).length, mappings: d.mappings.mappings || [], categories: d.mappings.categories || [] })
              }).catch(() => {})
              api.get(`/jobs/meta-analysis/entity-consolidation-cache/${v}`).then(r => {
                const d = r.data || {}
                if (d.frequency) setEntFreqResult(d.frequency)
                if (d.canonical) setEntConsolResult(d.canonical)
                if (d.mappings && d.mappings.mappings) setEntMapResult({ state: 'done', done: d.mappings.mappings.length, total: d.mappings.mappings.length, mappings: d.mappings.mappings, canonical_entities: d.mappings.canonical_entities || [] })
              }).catch(() => {})
            }
          }}
          placeholder="Select a completed run"
          options={runs.map(r => ({ value: r.id, label: `${r.name} (run #${r.id})` }))} />
        <Button size="small" icon={<ReloadOutlined />} onClick={() => {
          api.get('/jobs/analysis-runs', { params: { project_id: selectedProject } })
            .then(r => setRuns((Array.isArray(r.data) ? r.data : []).filter(x => x.status === 'done')))
            .catch(() => {})
        }}>Refresh</Button>
      </Space>
      <Space style={{ marginBottom: 16 }}>
        <Tooltip title="The LLM deployment used for all meta-analysis calls (sentiment clustering, co-mention comparison, dimension analysis, etc.). Larger models produce better narratives but cost more. Use the cheapest model for initial testing and a stronger model for production quality.">
          <Text type="secondary">LLM Model ⓘ:</Text>
        </Tooltip>
        <Select size="small" style={{ width: 160 }} value={metaModel} onChange={setMetaModel}
          options={availableModels.map(m => ({ value: m, label: m }))} />
        <Tooltip title="Number of parallel LLM calls. Higher = faster but burns through OpenAI rate limits quicker. Each meta-analysis step processes multiple items (e.g. entity pairs, dimension cells) — workers controls how many are processed simultaneously. Default: 6.">
          <Text type="secondary">Workers ⓘ:</Text>
        </Tooltip>
        <InputNumber size="small" min={1} max={20} value={metaWorkers} onChange={v => setMetaWorkers(v ?? 6)} style={{ width: 65 }} />
        <Tooltip title="Target entity for meta-analysis operations that use 'target only' filtering (co-mention pairs, dimension cells, heatmap cells). Uses consolidated entity names when entity consolidation has been applied. Leave blank to use all entities equally.">
          <Text type="secondary">Target entity ⓘ:</Text>
        </Tooltip>
        <Select size="small" style={{ width: 200 }} value={metaTargetEntity || undefined}
          onChange={v => setMetaTargetEntity(v || '')}
          allowClear placeholder="(none)"
          showSearch optionFilterProp="label"
          options={metaEntityOptions.map(e => ({ value: e, label: e }))} />
      </Space>

      {/* Data Quality / Repair Card */}
      <Card size="small" style={{ marginBottom: 16, borderColor: repairScan?.issues > 0 ? '#faad14' : '#d9d9d9' }}
        title={<span>Data Quality {repairScan && (
          repairScan.issues > 0
            ? <Tag color="warning" style={{ marginLeft: 8 }}>{repairScan.issues} issues</Tag>
            : <Tag color="success" style={{ marginLeft: 8 }}>All OK</Tag>
        )}</span>}
        extra={<Space>
          <Button size="small" icon={<SearchOutlined />} loading={repairLoading}
            disabled={!selectedRunId}
            onClick={async () => {
              setRepairLoading(true); setRepairScan(null); setRepairFixResult(null)
              try {
                const r = await api.get('/jobs/meta-analysis/repair-scan', { params: { run_id: selectedRunId } })
                setRepairScan(r.data)
              } catch { message.error('Failed to scan results') }
              setRepairLoading(false)
            }}>Scan</Button>
          {repairScan?.issues > 0 && (
            <Button size="small" type="primary" icon={<ToolOutlined />} loading={repairLoading}
              onClick={async () => {
                setRepairLoading(true); setRepairFixResult(null)
                try {
                  const r = await api.post('/jobs/meta-analysis/repair-fix', {
                    run_id: selectedRunId, model: metaModel, max_workers: metaWorkers,
                  }, { timeout: 300000 })
                  setRepairFixResult(r.data)
                  // Re-scan to update counts
                  const s = await api.get('/jobs/meta-analysis/repair-scan', { params: { run_id: selectedRunId } })
                  setRepairScan(s.data)
                  message.success(`Repair complete: ${r.data?.stats?.fixed_programmatic || 0} programmatic + ${r.data?.stats?.fixed_llm || 0} LLM fixes`)
                } catch { message.error('Repair failed') }
                setRepairLoading(false)
              }}>Repair</Button>
          )}
        </Space>}>
        {!repairScan && <Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>Scan a run to check for malformed result rows (truncated output, bad JSON, etc.).</Paragraph>}
        {repairScan && (
          <div>
            <Space wrap style={{ marginBottom: repairScan.samples?.length ? 8 : 0 }}>
              <Text style={{ fontSize: 12 }}>Total: {repairScan.total}</Text>
              <Tag color="green">{repairScan.ok} OK</Tag>
              {repairScan.breakdown.parse_error > 0 && <Tag color="red">{repairScan.breakdown.parse_error} parse errors</Tag>}
              {repairScan.breakdown.bad_items > 0 && <Tag color="orange">{repairScan.breakdown.bad_items} bad items</Tag>}
              {repairScan.breakdown.error_truncated > 0 && <Tag color="volcano">{repairScan.breakdown.error_truncated} truncated</Tag>}
              {repairScan.breakdown.error_other > 0 && <Tag color="default">{repairScan.breakdown.error_other} other errors</Tag>}
            </Space>
            {repairScan.samples?.length > 0 && (
              <Table size="small" dataSource={repairScan.samples} rowKey="id" pagination={false}
                scroll={{ y: 300 }}
                style={{ fontSize: 11 }}
                columns={[
                  { title: 'Category', dataIndex: 'category', width: 110, render: v => <Tag color={v === 'parse_error' ? 'red' : v === 'bad_items' ? 'orange' : v === 'error_truncated' ? 'volcano' : 'default'}>{v}</Tag> },
                  { title: 'Spec', dataIndex: 'spec_id', width: 130 },
                  { title: 'URL', dataIndex: 'source_url', ellipsis: true },
                  { title: 'Snippet', dataIndex: 'snippet', ellipsis: true, width: 250 },
                  { title: '', width: 60, render: (_, row) => (
                    <Button size="small" type="link" onClick={async () => {
                      setManualFixModal({ open: true, rowId: row.id, loading: true })
                      setManualFixData(null); setManualFixJson('')
                      try {
                        const r = await api.get(`/jobs/meta-analysis/repair-row/${row.id}`)
                        setManualFixData(r.data)
                        // Pre-fill: use existing result_json if it parses, otherwise the template
                        let initial = r.data.template
                        try {
                          const parsed = JSON.parse(r.data.result_json)
                          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                            initial = JSON.stringify(parsed, null, 2)
                          }
                        } catch {}
                        setManualFixJson(initial)
                      } catch { message.error('Failed to load row') }
                      setManualFixModal(prev => ({ ...prev, loading: false }))
                    }}>Fix</Button>
                  )},
                ]}
              />
            )}
          </div>
        )}
        {repairFixResult && (
          <Alert type="info" showIcon style={{ marginTop: 8 }}
            message={`Fixed ${repairFixResult.stats.fixed_programmatic} programmatically + ${repairFixResult.stats.fixed_llm} via LLM. ${repairFixResult.stats.unfixable} unfixable.`}
            description={repairFixResult.unfixable?.length > 0 ? (
              <div style={{ fontSize: 11, marginTop: 4 }}>
                {repairFixResult.unfixable.slice(0, 10).map((u, i) => (
                  <div key={i}><Text code>{u.spec_id}</Text> — {u.reason}</div>
                ))}
              </div>
            ) : null} />
        )}

        {/* Manual Fix Modal */}
        <Modal
          title={manualFixData ? `Manual Fix — ${manualFixData.analysis_type} (row #${manualFixData.id})` : 'Manual Fix'}
          open={manualFixModal.open}
          onCancel={() => setManualFixModal({ open: false, rowId: null, loading: false })}
          width={720}
          footer={[
            <Button key="cancel" onClick={() => setManualFixModal({ open: false, rowId: null, loading: false })}>Cancel</Button>,
            <Button key="save" type="primary" loading={manualFixSaving} disabled={manualFixModal.loading} onClick={async () => {
              // Validate JSON before sending
              try { JSON.parse(manualFixJson) } catch (e) { message.error(`Invalid JSON: ${e.message}`); return }
              setManualFixSaving(true)
              try {
                const r = await api.post('/jobs/meta-analysis/repair-manual', { row_id: manualFixModal.rowId, result_json: manualFixJson })
                message.success(`Saved — row is now: ${r.data.category}`)
                setManualFixModal({ open: false, rowId: null, loading: false })
                // Re-scan to update table
                const s = await api.get('/jobs/meta-analysis/repair-scan', { params: { run_id: selectedRunId } })
                setRepairScan(s.data)
              } catch (e) { message.error(e.response?.data?.detail || 'Save failed') }
              setManualFixSaving(false)
            }}>Save</Button>,
          ]}
        >
          {manualFixModal.loading ? (
            <div style={{ textAlign: 'center', padding: 24 }}><Spin /></div>
          ) : manualFixData && (
            <div>
              <Space direction="vertical" style={{ width: '100%', marginBottom: 12 }} size={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Spec: <Text code>{manualFixData.analysis_spec_id}</Text></Text>
                {manualFixData.source_url && <Text type="secondary" style={{ fontSize: 11 }}>URL: <a href={manualFixData.source_url} target="_blank" rel="noreferrer">{manualFixData.source_url}</a></Text>}
                {manualFixData.error && (
                  <Alert type="error" showIcon style={{ fontSize: 11 }}
                    message={<Text style={{ fontSize: 11 }}>{manualFixData.error}</Text>} />
                )}
              </Space>
              <div style={{ marginBottom: 8 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  Edit the JSON below to fix this result. The structure must match the <Text code>{manualFixData.analysis_type}</Text> schema.
                  Use &quot;Load Template&quot; for a blank valid structure.
                </Text>
              </div>
              <Space style={{ marginBottom: 8 }}>
                <Button size="small" onClick={() => setManualFixJson(manualFixData.template)}>Load Template</Button>
                <Button size="small" onClick={() => {
                  try {
                    const formatted = JSON.stringify(JSON.parse(manualFixJson), null, 2)
                    setManualFixJson(formatted)
                  } catch { message.error('Cannot format — invalid JSON') }
                }}>Format JSON</Button>
              </Space>
              <Input.TextArea
                rows={16}
                value={manualFixJson}
                onChange={e => setManualFixJson(e.target.value)}
                style={{ fontFamily: 'monospace', fontSize: 12 }}
              />
            </div>
          )}
        </Modal>
      </Card>

      <div style={{ display: 'flex', gap: 16 }}>
        {/* Cross-Thread Summarization */}
        <Card size="small" title={<span>Cross-Thread Summarization {prereqTag('summarize')}{promptEditBtn('summarize', 'system', 'Cross-Thread Summarization')}{lastRun('summarize') && <div>{lastRun('summarize')}</div>}</span>} style={cardStyle('summarize', { flex: 1 })}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={summaryLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/summarize', setSummaryLoading, setSummaryResult)}>Generate</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Summarize sentiment, entity, dimension, and topic findings across all threads in this run.
          </Paragraph>
          {summaryResult && (
            <div style={{ marginTop: 8 }}>
              {Object.entries(summaryResult.summaries || {}).map(([key, text]) => (
                <div key={key} style={{ marginBottom: 8 }}>
                  <Text strong>{key}</Text>
                  <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{text}</Paragraph>
                </div>
              ))}
              {summaryResult.saved_as && <Tag color="green">Saved: {summaryResult.saved_as}</Tag>}
            </div>
          )}
        </Card>

        {/* Comparison Context */}
        <Card size="small" title={<span>Comparison Context {prereqTag('comparison')}{promptEditBtn('comparison', 'system', 'Comparison Context')}{lastRun('comparison') && <div>{lastRun('comparison')}</div>}</span>} style={cardStyle('comparison', { flex: 1 })}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={compLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/comparison-context', setCompLoading, setCompResult)}>Generate</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            For each pairwise comparison winner, summarize why across threads.
          </Paragraph>
          {compResult && (
            <div style={{ marginTop: 8 }}>
              {(compResult.comparisons || []).map((c, i) => (
                <Card key={i} size="small" style={{ marginBottom: 8, background: '#fafafa' }}>
                  <Text strong>{c.entity_a} vs {c.entity_b}</Text>
                  {c.dimension && <Tag style={{ marginLeft: 8 }}>{c.dimension}</Tag>}
                  <div style={{ marginTop: 4 }}><Text type="secondary">Winner: </Text><Text strong>{c.winner}</Text></div>
                  <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{c.context}</Paragraph>
                </Card>
              ))}
              {compResult.saved_as && <Tag color="green">Saved: {compResult.saved_as}</Tag>}
            </div>
          )}
        </Card>
      </div>

      {/* Tag + Entity Consolidation — side by side */}
      <div style={{ display: 'flex', gap: 16, marginTop: 16, alignItems: 'flex-start' }}>
        {/* Tag Consolidation (4-step) */}
        <Card size="small" title={<span>Tag Consolidation {prereqTag('tag_consolidation')}{promptEditBtn('tag_consolidate', 'system', 'Tag Consolidation')}{lastRun('tag_consolidation') && <div>{lastRun('tag_consolidation')}</div>}</span>} style={cardStyle('tag_consolidation', { flex: 1 })}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            4-step flow: (1) Build frequency table, (2) LLM generates categories, (3) LLM maps tags → categories (batched, async), (4) Apply mappings. Originals are preserved; a <code>consolidated_tag</code> key is added alongside.
          </Paragraph>

          {/* Load cached results from previous runs */}
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <Button size="small" icon={<ReloadOutlined />} disabled={!selectedRunId}
              onClick={async () => {
                try {
                  const r = await api.get(`/jobs/meta-analysis/tag-consolidation-cache/${selectedRunId}`)
                  const d = r.data || {}
                  let loaded = []
                  if (d.frequency) { setFreqResult(d.frequency); loaded.push('frequencies') }
                  if (d.categories) { setConsolidateResult(d.categories); loaded.push('categories') }
                  if (d.mappings && d.mappings.mappings) {
                    setMapResult({ state: 'done', done: d.mappings.mappings.length, total: d.mappings.mappings.length, mappings: d.mappings.mappings, categories: d.mappings.categories || [] })
                    loaded.push('mappings')
                  }
                  if (loaded.length) message.success(`Loaded cached: ${loaded.join(', ')}`)
                  else message.info('No cached results found for this run')
                } catch { message.error('Failed to load cache') }
              }}>Load Cached Results</Button>
          </div>

          {/* Step 1: Frequency Table */}
          <div style={{ marginTop: 8 }}>
            <Button size="small" icon={<ThunderboltOutlined />} loading={freqLoading} disabled={!selectedRunId}
              onClick={async () => {
                setFreqLoading(true); setConsolidateResult(null); setMapResult(null); setApplyResult(null)
                try {
                  const r = await api.post('/jobs/meta-analysis/tag-frequency', { project_id: selectedProject, run_id: selectedRunId })
                  setFreqResult(r.data); message.success(`${r.data.total_unique} unique tags found`)
                } catch { message.error('Failed to get frequencies') }
                setFreqLoading(false)
              }}>Step 1: Get Tag Frequencies</Button>
          </div>

          {freqResult && (
            <div style={{ marginTop: 8 }}>
              <Text type="secondary" style={{ fontSize: 11 }}>{freqResult.total_unique} unique tags, {freqResult.total_mentions} total mentions</Text>
              <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                {(freqResult.frequency || []).map((f, i) => (
                  <div key={i}><Tag style={{ fontSize: 11 }}>{f.tag}</Tag> <Text type="secondary">{f.count}</Text></div>
                ))}
              </div>

              {/* Step 2: LLM Category Generation */}
              <Divider style={{ margin: '8px 0' }} />
              <Space>
                <Tooltip title="The number of consolidated categories the LLM should group your tags into. A higher number preserves more nuance but gives a busier chart. A lower number is simpler but may merge distinct topics. The LLM may return slightly fewer if it deems categories empty. Default: 15.">
                <Text type="secondary" style={{ fontSize: 11 }}>Target categories: ⓘ</Text>
              </Tooltip>
                <InputNumber size="small" min={3} max={50} value={targetCategories} onChange={v => setTargetCategories(v ?? 15)} style={{ width: 65 }} />
                <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={consolidateLoading}
                  onClick={async () => {
                    setConsolidateLoading(true); setMapResult(null); setApplyResult(null)
                    try {
                      const r = await api.post('/jobs/meta-analysis/tag-consolidate', {
                        project_id: selectedProject, run_id: selectedRunId,
                        frequency: freqResult.frequency, target_categories: targetCategories,
                      })
                      setConsolidateResult(r.data); message.success(`${r.data.new_category_count} categories generated`)
                    } catch { message.error('Category generation failed') }
                    setConsolidateLoading(false)
                  }}>Step 2: Generate Categories</Button>
              </Space>
            </div>
          )}

          {consolidateResult && (
            <div style={{ marginTop: 8 }}>
              <Text strong style={{ fontSize: 12 }}>Categories ({consolidateResult.new_category_count}):</Text>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                {(consolidateResult.categories || []).map((c, i) => (
                  <Tag key={i} color="blue" title={c.description}>{c.name}</Tag>
                ))}
              </div>

              {/* Step 3: Map Tags to Categories (async with progress) */}
              <Divider style={{ margin: '8px 0' }} />
              <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={mapLoading} disabled={mapResult?.state === 'done'}
                onClick={async () => {
                  setMapLoading(true); setApplyResult(null)
                  try {
                    await api.post('/jobs/meta-analysis/tag-map', {
                      project_id: selectedProject, run_id: selectedRunId,
                      frequency: freqResult.frequency, categories: consolidateResult.categories,
                    })
                    // Start polling for progress
                    if (mapPollRef.current) clearInterval(mapPollRef.current)
                    mapPollRef.current = setInterval(async () => {
                      try {
                        const p = await api.get(`/jobs/meta-analysis/tag-map-progress/${selectedRunId}`)
                        setMapResult(p.data)
                        if (p.data.state === 'done') {
                          clearInterval(mapPollRef.current)
                          mapPollRef.current = null
                          setMapLoading(false)
                          message.success(`Mapped ${(p.data.mappings || []).length} tags`)
                        }
                      } catch {
                        clearInterval(mapPollRef.current)
                        mapPollRef.current = null
                        setMapLoading(false)
                      }
                    }, 2000)
                  } catch {
                    message.error('Failed to start tag mapping')
                    setMapLoading(false)
                  }
                }}>Step 3: Map Tags → Categories</Button>

              {mapResult && mapResult.state === 'running' && (
                <div style={{ marginTop: 8 }}>
                  <Progress percent={mapResult.total ? Math.round((mapResult.done / mapResult.total) * 100) : 0}
                    size="small" status="active"
                    format={() => `${mapResult.done}/${mapResult.total} tags`} />
                </div>
              )}

              {mapResult && mapResult.state === 'done' && (
                <Collapse size="small" style={{ marginTop: 8 }} defaultActiveKey={[]}
                  items={[{
                    key: 'tag-mappings',
                    label: <Text strong style={{ fontSize: 12 }}>Mappings ({(mapResult.mappings || []).length})</Text>,
                    children: (
                      <>
                  <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                    {(mapResult.mappings || []).map((m, i) => (
                      <div key={i}><Tag style={{ fontSize: 11 }}>{m.original}</Tag> → <Tag color="blue" style={{ fontSize: 11 }}>{m.new_category}</Tag></div>
                    ))}
                  </div>

                  {/* Step 4: Apply */}
                  <Divider style={{ margin: '8px 0' }} />
                  <Button size="small" type="primary" danger icon={<ThunderboltOutlined />} loading={applyLoading}
                    onClick={async () => {
                      setApplyLoading(true)
                      try {
                        const r = await api.post('/jobs/meta-analysis/tag-apply', {
                          project_id: selectedProject, run_id: selectedRunId,
                          mappings: mapResult.mappings,
                        })
                        setApplyResult(r.data); message.success(`Applied to ${r.data.rows_updated} rows`)
                      } catch { message.error('Apply failed') }
                      setApplyLoading(false)
                    }}>Step 4: Apply Mappings</Button>

                  {applyResult && (
                    <div style={{ marginTop: 8 }}>
                      <Tag color="green">{applyResult.rows_updated} rows updated</Tag>
                      <Tag>{applyResult.mappings_applied} mappings applied</Tag>
                      <Tag>{applyResult.total_rows} total rows checked</Tag>
                    </div>
                  )}
                      </>
                    ),
                  }]}
                />
              )}
            </div>
          )}
        </Card>

        {/* Entity Name Consolidation (4-step) */}
        <Card size="small" title={<span>Entity Name Consolidation {prereqTag('entity_consolidation')}{promptEditBtn('entity_consolidate', 'system', 'Entity Consolidation')}</span>}
          style={cardStyle('entity_consolidation', { flex: 1 })}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Merge variant entity spellings (e.g. &quot;Wells Fargo&quot;, &quot;WF&quot;, &quot;wells fargo&quot;) into canonical names.
            4-step flow: (1) Build frequency table from PostEntity, (2) LLM groups variants, (3) LLM maps all → canonical (batched), (4) Apply.
            A <code>canonical_name</code> column is set on PostEntity; <code>consolidated_entity_name</code> is added to sentiment results.
          </Paragraph>

          {/* Load cache */}
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <Button size="small" icon={<ReloadOutlined />} disabled={!selectedRunId}
              onClick={async () => {
                try {
                  const r = await api.get(`/jobs/meta-analysis/entity-consolidation-cache/${selectedRunId}`)
                  const d = r.data || {}
                  let loaded = []
                  if (d.frequency) { setEntFreqResult(d.frequency); loaded.push('frequencies') }
                  if (d.canonical) { setEntConsolResult(d.canonical); loaded.push('canonical') }
                  if (d.mappings && d.mappings.mappings) {
                    setEntMapResult({ state: 'done', done: d.mappings.mappings.length, total: d.mappings.mappings.length, mappings: d.mappings.mappings, canonical_entities: d.mappings.canonical_entities || [] })
                    loaded.push('mappings')
                  }
                  if (loaded.length) message.success(`Loaded cached: ${loaded.join(', ')}`)
                  else message.info('No cached entity results found')
                } catch { message.error('Failed to load entity cache') }
              }}>Load Cached Results</Button>
          </div>

          {/* Step 1: Entity Frequency */}
          <div style={{ marginTop: 8 }}>
            <Button size="small" icon={<ThunderboltOutlined />} loading={entFreqLoading} disabled={!selectedRunId}
              onClick={async () => {
                setEntFreqLoading(true); setEntConsolResult(null); setEntMapResult(null); setEntApplyResult(null)
                try {
                  const r = await api.post('/jobs/meta-analysis/entity-frequency', { project_id: selectedProject, run_id: selectedRunId })
                  setEntFreqResult(r.data); message.success(`${r.data.total_unique} unique entities found`)
                } catch { message.error('Failed to get entity frequencies') }
                setEntFreqLoading(false)
              }}>Step 1: Get Entity Frequencies</Button>
          </div>

          {entFreqResult && (
            <div style={{ marginTop: 8 }}>
              <Text type="secondary" style={{ fontSize: 11 }}>{entFreqResult.total_unique} unique entities, {entFreqResult.total_mentions} total mentions</Text>
              <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                {(entFreqResult.frequency || []).map((f, i) => (
                  <div key={i}>
                    <Tag style={{ fontSize: 11 }}>{f.entity_name}</Tag>
                    <Text type="secondary" style={{ fontSize: 11 }}>{f.count}×</Text>
                    {f.entity_type && <Tag color="geekblue" style={{ fontSize: 10 }}>{f.entity_type}</Tag>}
                    <Text type="secondary" style={{ fontSize: 10 }}>avg={f.avg_score}</Text>
                  </div>
                ))}
              </div>

              {/* Step 2: LLM Canonical Grouping */}
              <Divider style={{ margin: '8px 0' }} />
              <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={entConsolLoading}
                onClick={async () => {
                  setEntConsolLoading(true); setEntMapResult(null); setEntApplyResult(null)
                  try {
                    const r = await api.post('/jobs/meta-analysis/entity-consolidate', {
                      project_id: selectedProject, run_id: selectedRunId,
                      frequency: entFreqResult.frequency,
                    })
                    setEntConsolResult(r.data); message.success(`${r.data.canonical_count} canonical entities identified`)
                  } catch { message.error('Entity consolidation failed') }
                  setEntConsolLoading(false)
                }}>Step 2: Identify Canonical Entities</Button>
            </div>
          )}

          {entConsolResult && (
            <div style={{ marginTop: 8 }}>
              <Text strong style={{ fontSize: 12 }}>Canonical Entities ({entConsolResult.canonical_count}):</Text>
              <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                {(entConsolResult.canonical_entities || []).map((ce, i) => (
                  <div key={i} style={{ marginBottom: 4 }}>
                    <Tag color="blue" style={{ fontSize: 11 }}>{ce.canonical_name}</Tag>
                    {ce.entity_type && <Tag color="geekblue" style={{ fontSize: 10 }}>{ce.entity_type}</Tag>}
                    <Text type="secondary" style={{ fontSize: 10 }}>variants: {(ce.variants || []).join(', ')}</Text>
                  </div>
                ))}
              </div>

              {/* Step 3: Map All Entities → Canonical (async batch) */}
              <Divider style={{ margin: '8px 0' }} />
              <Button size="small" type="primary" icon={<ThunderboltOutlined />} loading={entMapLoading} disabled={entMapResult?.state === 'done'}
                onClick={async () => {
                  setEntMapLoading(true); setEntApplyResult(null)
                  try {
                    await api.post('/jobs/meta-analysis/entity-map', {
                      project_id: selectedProject, run_id: selectedRunId,
                      frequency: entFreqResult.frequency,
                      canonical_entities: entConsolResult.canonical_entities,
                    })
                    if (entMapPollRef.current) clearInterval(entMapPollRef.current)
                    entMapPollRef.current = setInterval(async () => {
                      try {
                        const p = await api.get(`/jobs/meta-analysis/entity-map-progress/${selectedRunId}`)
                        setEntMapResult(p.data)
                        if (p.data.state === 'done') {
                          clearInterval(entMapPollRef.current)
                          entMapPollRef.current = null
                          setEntMapLoading(false)
                          message.success(`Mapped ${(p.data.mappings || []).length} entities`)
                        }
                      } catch {
                        clearInterval(entMapPollRef.current)
                        entMapPollRef.current = null
                        setEntMapLoading(false)
                      }
                    }, 2000)
                  } catch {
                    message.error('Failed to start entity mapping')
                    setEntMapLoading(false)
                  }
                }}>Step 3: Map Entities → Canonical</Button>

              {entMapResult && entMapResult.state === 'running' && (
                <div style={{ marginTop: 8 }}>
                  <Progress percent={entMapResult.total ? Math.round((entMapResult.done / entMapResult.total) * 100) : 0}
                    size="small" status="active"
                    format={() => `${entMapResult.done}/${entMapResult.total} entities`} />
                </div>
              )}

              {entMapResult && entMapResult.state === 'done' && (() => {
                const mapped = (entMapResult.mappings || []).filter(m => m.canonical_name !== 'OMIT')
                const omitted = (entMapResult.mappings || []).filter(m => m.canonical_name === 'OMIT')
                return (
                <Collapse size="small" style={{ marginTop: 8 }} defaultActiveKey={[]}
                  items={[{
                    key: 'entity-mappings',
                    label: <Text strong style={{ fontSize: 12 }}>Mapped: {mapped.length} &nbsp;<Text type="secondary" style={{ fontSize: 11 }}>Omitted: {omitted.length}</Text></Text>,
                    children: (
                      <>
                  <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 4, fontSize: 12, lineHeight: '20px' }}>
                    {mapped.map((m, i) => (
                      <div key={`m${i}`}><Tag style={{ fontSize: 11 }}>{m.original}</Tag> → <Tag color="blue" style={{ fontSize: 11 }}>{m.canonical_name}</Tag></div>
                    ))}
                    {omitted.length > 0 && (
                      <>
                        <Divider style={{ margin: '4px 0', fontSize: 11 }} plain>Omitted ({omitted.length})</Divider>
                        {omitted.map((m, i) => (
                          <div key={`o${i}`}><Tag style={{ fontSize: 11, opacity: 0.5 }}>{m.original}</Tag> <Text type="secondary" style={{ fontSize: 10 }}>OMIT</Text></div>
                        ))}
                      </>
                    )}
                  </div>

                  {/* Step 4: Apply */}
                  <Divider style={{ margin: '8px 0' }} />
                  <Space style={{ marginBottom: 8 }}>
                    <Checkbox checked={entOmitUnmapped} onChange={e => setEntOmitUnmapped(e.target.checked)}>
                      <Text style={{ fontSize: 12 }}>Remove non-matching entities</Text>
                    </Checkbox>
                    <Tooltip title="When checked, entities marked OMIT (generic terms, non-entities) get their canonical_name set to empty, effectively removing them from consolidated views. When unchecked, OMIT entries are left unchanged.">
                      <Text type="secondary" style={{ fontSize: 11 }}>ⓘ</Text>
                    </Tooltip>
                  </Space>
                  <div>
                  <Button size="small" type="primary" danger icon={<ThunderboltOutlined />} loading={entApplyLoading}
                    onClick={async () => {
                      setEntApplyLoading(true)
                      try {
                        const r = await api.post('/jobs/meta-analysis/entity-apply', {
                          project_id: selectedProject, run_id: selectedRunId,
                          mappings: entMapResult.mappings,
                          omit_unmapped: entOmitUnmapped,
                        })
                        setEntApplyResult(r.data)
                        message.success(`Applied: ${r.data.entity_rows_updated} PostEntity rows + ${r.data.result_rows_updated} result rows. ${r.data.omitted} omitted.`)
                      } catch { message.error('Entity apply failed') }
                      setEntApplyLoading(false)
                    }}>Step 4: Apply Entity Mappings</Button>
                  </div>

                  {entApplyResult && (
                    <div style={{ marginTop: 8 }}>
                      <Tag color="green">{entApplyResult.entity_rows_updated} PostEntity rows updated</Tag>
                      <Tag color="green">{entApplyResult.result_rows_updated} result rows updated</Tag>
                      <Tag>{entApplyResult.mappings_applied} mappings applied</Tag>
                      {entApplyResult.omitted > 0 && <Tag color="orange">{entApplyResult.omitted} omitted</Tag>}
                    </div>
                  )}
                      </>
                    ),
                  }]}
                />
                )
              })()}
            </div>
          )}
        </Card>
      </div>

      {/* Backfill Dates — separate row */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Backfill Thread Dates"
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={dateLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/backfill-dates', setDateLoading, setDateResult)}>Patch Dates</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Retroactively match thread URLs against staging data, thread_dates.json, and RawPost records to fill in missing <code>source_created_date</code> on analysis results.
            No LLM calls — pure data matching. This enables time-series charts for older runs that were missing date data.
          </Paragraph>
          {dateResult && (
            <div style={{ marginTop: 8 }}>
              <Text>{dateResult.message}</Text>
              <div style={{ marginTop: 8 }}>
                <Tag color="green">{dateResult.patched} patched</Tag>
                <Tag color="blue">{dateResult.already_had} already had dates</Tag>
                {dateResult.still_missing > 0 && <Tag color="orange">{dateResult.still_missing} still missing</Tag>}
                <Tag>{dateResult.date_sources_found} date sources found</Tag>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Keyword Cleanup — separate row */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Keyword / Phrase Cleanup {prereqTag('keyword_cleanup')}{promptEditBtn('keyword_cleanup', 'system', 'Keyword Cleanup')}{lastRun('keyword_cleanup') && <div>{lastRun('keyword_cleanup')}</div>}</span>}
          style={cardStyle('keyword_cleanup')}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={kwLoading} disabled={!selectedRunId}
            onClick={() => runAction('/jobs/meta-analysis/keyword-cleanup', setKwLoading, setKwResult)}>Clean Keywords</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Uses LLM to identify and remove filler words, stop words, and noise from the TF-IDF keyword extraction.
            Removed terms get their TF-IDF score zeroed out (soft delete) so they no longer appear in top-words/phrases charts.
          </Paragraph>
          {kwResult && (
            <div style={{ marginTop: 8 }}>
              <div style={{ marginBottom: 8 }}>
                <Tag color="green">{(kwResult.words || []).filter(w => w.action === 'keep').length} words kept</Tag>
                <Tag color="red">{kwResult.removed_words || 0} words removed</Tag>
                <Tag color="green">{(kwResult.phrases || []).filter(p => p.action === 'keep').length} phrases kept</Tag>
                <Tag color="red">{kwResult.removed_phrases || 0} phrases removed</Tag>
                <Tag>{kwResult.removed_word_rows || 0} + {kwResult.removed_phrase_rows || 0} DB rows zeroed</Tag>
              </div>
              <div style={{ display: 'flex', gap: 16 }}>
                <div style={{ flex: 1 }}>
                  <Text strong style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Words</Text>
                  <div style={{ maxHeight: 250, overflow: 'auto', fontSize: 11, lineHeight: '18px' }}>
                    {(kwResult.words || []).map((w, i) => (
                      <div key={i} style={{ marginBottom: 2 }}>
                        <Tag color={w.action === 'keep' ? 'green' : 'red'} style={{ fontSize: 10 }}>{w.term}</Tag>
                        <Text type="secondary" style={{ fontSize: 10 }}>{w.reason}</Text>
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <Text strong style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Phrases</Text>
                  <div style={{ maxHeight: 250, overflow: 'auto', fontSize: 11, lineHeight: '18px' }}>
                    {(kwResult.phrases || []).map((p, i) => (
                      <div key={i} style={{ marginBottom: 2 }}>
                        <Tag color={p.action === 'keep' ? 'green' : 'red'} style={{ fontSize: 10 }}>{p.term}</Tag>
                        <Text type="secondary" style={{ fontSize: 10 }}>{p.reason}</Text>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {kwResult.saved_as && <div style={{ marginTop: 6 }}><Tag color="green" style={{ fontSize: 10 }}>Saved: {kwResult.saved_as}</Tag></div>}
            </div>
          )}
        </Card>
      </div>

      {/* Sentiment Clustering — 3 methods */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Sentiment Clustering {prereqTag('sentiment_cluster')}</span>} style={cardStyle('sentiment_cluster')}>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {/* Method 1: Polarity (existing) */}
            <Card size="small" type="inner" title={<span>Polarity-Based {promptEditBtn('sentiment_cluster', 'stage1_system', 'Clustering Prompt')}{promptEditBtn('sentiment_cluster', 'stage2_system', 'Summary Prompt')}</span>} style={{ flex: 1, minWidth: 280 }}
              extra={<Space>
                <Tooltip title="Maximum analysis items (posts with polarity scores) to process. Higher = more comprehensive clustering but more LLM tokens. Items are sorted by absolute polarity score, so the most strongly positive/negative posts are prioritized. Default: 400.">
                  <InputNumber size="small" min={50} max={1000} value={clusterMaxItems} onChange={v => setClusterMaxItems(v ?? 400)} style={{ width: 70 }} addonBefore="Max" />
                </Tooltip>
                <Button type="primary" size="small" icon={<ThunderboltOutlined />}
                  loading={clusterLoading} disabled={!selectedRunId}
                  onClick={async () => {
                    if (!selectedRunId) { message.warning('Select a run first'); return }
                    setClusterLoading(true)
                    try {
                      const r = await api.post('/jobs/meta-analysis/sentiment-cluster', {
                        project_id: selectedProject, run_id: selectedRunId,
                        max_items: clusterMaxItems, model: metaModel, max_workers: metaWorkers,
                      }, { timeout: 300000 })
                      setClusterResult(r.data)
                      message.success('Polarity clustering complete')
                      fetchStatus(selectedRunId)
                    } catch { message.error('Clustering failed') }
                    finally { setClusterLoading(false) }
                  }}>Run</Button>
              </Space>}>
              <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
                Splits items into positive/negative, then LLM discovers thematic groups within each.
              </Paragraph>
              {clusterResult && <Tag color="green" style={{ fontSize: 10 }}>Done</Tag>}
            </Card>

            {/* Method 2: Tag-based */}
            <Card size="small" type="inner" title="Tag-Based" style={{ flex: 1, minWidth: 280 }}
              extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
                loading={clusterLoading} disabled={!selectedRunId}
                onClick={async () => {
                  if (!selectedRunId) { message.warning('Select a run first'); return }
                  setClusterLoading(true)
                  try {
                    await api.post('/jobs/meta-analysis/sentiment-cluster-tags', {
                      project_id: selectedProject, run_id: selectedRunId,
                      model: metaModel, max_workers: metaWorkers,
                    }, { timeout: 300000 })
                    message.success('Tag-based clustering complete')
                    fetchStatus(selectedRunId)
                  } catch { message.error('Tag clustering failed') }
                  finally { setClusterLoading(false) }
                }}>Run</Button>}>
              <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
                Groups by entity-sentiment tags (LLM consolidates near-duplicates), then computes avg sentiment per tag.
              </Paragraph>
            </Card>

            {/* Method 3: Discovery */}
            <Card size="small" type="inner" title="Discovery (Map-Refine)" style={{ flex: 1, minWidth: 280 }}
              extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
                loading={clusterLoading} disabled={!selectedRunId}
                onClick={async () => {
                  if (!selectedRunId) { message.warning('Select a run first'); return }
                  setClusterLoading(true)
                  try {
                    await api.post('/jobs/meta-analysis/sentiment-cluster-discovery', {
                      project_id: selectedProject, run_id: selectedRunId,
                      sample_size: 300, batch_size: 50,
                      model: metaModel, max_workers: metaWorkers,
                    }, { timeout: 600000 })
                    message.success('Discovery clustering complete')
                    fetchStatus(selectedRunId)
                  } catch { message.error('Discovery clustering failed') }
                  finally { setClusterLoading(false) }
                }}>Run</Button>}>
              <Paragraph type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
                Samples high-sentiment items and sequentially refines clusters across batches. Keeps representative quotes.
              </Paragraph>
            </Card>
          </div>
        </Card>
      </div>

      {/* Thread Content Index */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Thread Content Index"
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={indexLoading} disabled={!selectedProject}
            onClick={async () => {
              setIndexLoading(true)
              try {
                const r = await api.post('/jobs/meta-analysis/build-thread-index', {
                  project_id: selectedProject,
                }, { timeout: 120000 })
                setIndexStatus({ indexed: true, in_memory: true, persisted: true, threads_indexed: r.data.threads_indexed, last_built: new Date().toISOString() })
                message.success(`Indexed ${r.data.threads_indexed.toLocaleString()} threads (${r.data.files_scanned} files) in ${r.data.elapsed_seconds}s`)
              } catch { message.error('Index build failed') }
              finally { setIndexLoading(false) }
            }}>Build Index</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Builds a persistent URL lookup index from all scraped posts &amp; comments in staging.
            The index is saved to disk and auto-loaded on demand, so it survives server restarts.
          </Paragraph>
          {indexStatus && indexStatus.indexed && (
            <Space direction="vertical" size={4}>
              <Tag color="green" style={{ fontSize: 10 }}>
                {indexStatus.threads_indexed.toLocaleString()} threads indexed
                {indexStatus.last_built && ` · built ${new Date(indexStatus.last_built).toLocaleString()}`}
              </Tag>
              <Space size={8}>
                {indexStatus.persisted && <Tag color="blue" style={{ fontSize: 10 }}>Persisted to disk</Tag>}
                {indexStatus.in_memory && <Tag color="cyan" style={{ fontSize: 10 }}>In memory</Tag>}
                {indexStatus.persisted && !indexStatus.in_memory && <Tag color="default" style={{ fontSize: 10 }}>Will auto-load on first use</Tag>}
              </Space>
            </Space>
          )}
          {indexStatus && !indexStatus.indexed && (
            <Tag color="default" style={{ fontSize: 10 }}>Not built yet</Tag>
          )}
        </Card>
      </div>

      {/* Co-Mention Pair Comparison */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Semantic Sentiment Map {prereqTag('semantic_map')}</span>}
          style={cardStyle('semantic_map')}
          extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
            loading={semanticLoading} disabled={!selectedRunId || !isMetaEnabled('semantic_map')}
            onClick={async () => {
              setSemanticLoading(true)
              try {
                const r = await api.post('/jobs/semantic-map/build-embeddings', {
                  project_id: selectedProject, run_id: selectedRunId,
                  min_abs_score: 0.5, include_comments: true, max_items: 5000,
                }, { timeout: 300000 })
                message.success(`Embedded ${r.data.items} items`)
                await api.post('/jobs/semantic-map/build-umap', { run_id: selectedRunId }, { timeout: 120000 })
                message.success('3D projection complete')
                setSemanticStatus({ has_embeddings: true, has_umap: true, n_items: r.data.items })
              } catch (e) { message.error(e.response?.data?.detail || 'Build failed') }
              finally { setSemanticLoading(false) }
            }}>Build Embeddings + 3D Projection</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Generates Ada text embeddings for entity sentiment items (evidence text), then runs PCA 3D projection.
            Results power the Semantic Map visualization tab. No LLM calls — uses the Ada embedding API.
          </Paragraph>
          {semanticStatus && (
            <Space style={{ marginTop: 8 }}>
              {semanticStatus.has_embeddings && <Tag color="green" style={{ fontSize: 10 }}>Embeddings: {semanticStatus.n_items} items</Tag>}
              {semanticStatus.has_umap && <Tag color="blue" style={{ fontSize: 10 }}>3D ready</Tag>}
              {!semanticStatus.has_embeddings && <Tag color="default" style={{ fontSize: 10 }}>Not built</Tag>}
            </Space>
          )}
        </Card>
      </div>

      {/* Co-Mention Pair Comparison */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Co-Mention Pair Comparison {prereqTag('comention_pairs')}{promptEditBtn('comention_pairs', 'system', 'Co-Mention Pairs')}{lastRun('comention_pairs') && <div>{lastRun('comention_pairs')}</div>}</span>}
          style={cardStyle('comention_pairs')}
          extra={<Space>
            <Tooltip title="Maximum thread contexts (text excerpts) to send to the LLM per entity pair. If a pair co-occurs in more threads than this, a random sample is used. Higher = more thorough comparison but more tokens. Default: 400.">
              <Text type="secondary" style={{ fontSize: 11 }}>Max contexts:</Text>
            </Tooltip>
            <InputNumber size="small" min={5} max={1000} value={pairMaxContexts} onChange={v => setPairMaxContexts(v ?? 400)} style={{ width: 65 }} />
            <Tooltip title="Minimum number of threads where both entities must co-occur for the pair to be analyzed. Set to 1 to include all pairs. Set higher (e.g. 3-5) to focus on frequently co-occurring entities and skip rare pairings. Default: 1.">
              <Text type="secondary" style={{ fontSize: 11 }}>Min co-mentions:</Text>
            </Tooltip>
            <InputNumber size="small" min={1} max={100} value={pairMinComentions} onChange={v => setPairMinComentions(v ?? 1)} style={{ width: 55 }} />
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={pairLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setPairLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/comention-pairs', {
                    project_id: selectedProject, run_id: selectedRunId,
                    max_contexts: pairMaxContexts, min_comentions: pairMinComentions,
                    target_only: pairTargetOnly, target_entity: metaTargetEntity, model: metaModel, max_workers: metaWorkers,
                  }, { timeout: 300000 })
                  setPairResult(r.data)
                  message.success(`Compared ${r.data.total_pairs} entity pairs`)
                  fetchStatus(selectedRunId)
                } catch { message.error('Pair comparison failed') }
                finally { setPairLoading(false) }
              }}>Compare Pairs</Button>
          </Space>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            For every entity pair that co-occurs in threads, generate an LLM comparison of how they are discussed together.
            When a pair has more contexts than the max, a random sample is used. Results include sentiment winner, key themes, and a comparative summary per pair.
          </Paragraph>
          <div style={{ marginTop: 8 }}>
            <Tooltip title="When ON: only analyze pairs that include the target entity selected above. When OFF: analyze all entity pairs. Use this to focus on how your target entity is discussed relative to others. Default: OFF.">
              <Checkbox checked={pairTargetOnly} onChange={e => setPairTargetOnly(e.target.checked)}>
                <Text style={{ fontSize: 12 }}>Target entity only</Text>
              </Checkbox>
            </Tooltip>
          </div>
          {pairResult && (
            <div style={{ marginTop: 8 }}>
              <Tag color="green" style={{ fontSize: 10 }}>
                {pairResult.saved_as ? `Saved: ${pairResult.saved_as}` : `${pairResult.total_pairs} pairs compared`}
              </Tag>
              <div style={{ marginTop: 8, maxHeight: 400, overflow: 'auto' }}>
                {(pairResult.pairs || []).map((p, i) => (
                  <Card key={i} size="small" style={{ marginBottom: 8, background: '#fafafa' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <Text strong>{p.entity_a} vs {p.entity_b}</Text>
                      <Space>
                        <Tag>{p.co_mention_count} co-mentions</Tag>
                        {p.sentiment_winner && p.sentiment_winner !== 'tie' && (
                          <Tag color="blue">Winner: {p.sentiment_winner}</Tag>
                        )}
                        {p.sentiment_winner === 'tie' && <Tag>Tie</Tag>}
                      </Space>
                    </div>
                    <div style={{ marginBottom: 4, fontSize: 12 }}>
                      <Tag color={p.a_avg_score < 0 ? 'red' : 'green'}>{p.entity_a}: {p.a_avg_score?.toFixed(2)}</Tag>
                      <Tag color={p.b_avg_score < 0 ? 'red' : 'green'}>{p.entity_b}: {p.b_avg_score?.toFixed(2)}</Tag>
                    </div>
                    <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{p.comparison}</Paragraph>
                    {p.key_themes?.length > 0 && (
                      <div>{p.key_themes.map((t, j) => <Tag key={j} style={{ fontSize: 10 }}>{t}</Tag>)}</div>
                    )}
                  </Card>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Dimension Name Consolidation (fix typos) */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Dimension Name Consolidation {prereqTag('dimension_consolidation')}{promptEditBtn('dimension_consolidate', 'system', 'Dimension Consolidation')}{lastRun('dimension_consolidation') && <div>{lastRun('dimension_consolidation')}</div>}</span>}
          style={cardStyle('dimension_consolidation')}
          extra={<Space>
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={dimConsolLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                const dims = dimCanonicalInput.split(',').map(s => s.trim()).filter(Boolean)
                if (!dims.length) { message.warning('Enter at least one canonical dimension name'); return }
                setDimConsolLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-consolidate', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, canonical_dimensions: dims,
                  }, { timeout: 120000 })
                  if (r.data?.error) { message.error(r.data.error); setDimConsolResult(null) }
                  else { setDimConsolResult(r.data); message.success(`Found ${r.data.found_dimensions} unique dims → ${r.data.canonical_dimensions?.length} canonical`) }
                } catch { message.error('Dimension consolidation failed') }
                finally { setDimConsolLoading(false) }
              }}>Analyze</Button>
            <Button size="small" disabled={!selectedRunId}
              onClick={async () => {
                try {
                  const r = await api.get(`/jobs/meta-analysis/dimension-consolidation-cache/${selectedRunId}`)
                  if (r.data?.mappings) { setDimConsolResult(r.data); message.success('Loaded cached mappings') }
                  else { message.info('No cached mappings found') }
                } catch { message.error('Failed to load cache') }
              }}>Load Cache</Button>
            <Button type="primary" size="small" danger
              loading={dimConsolApplyLoading}
              disabled={!dimConsolResult?.mappings?.length || !selectedRunId}
              onClick={async () => {
                setDimConsolApplyLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-apply', {
                    project_id: selectedProject, run_id: selectedRunId,
                    mappings: dimConsolResult.mappings,
                  }, { timeout: 120000 })
                  if (r.data?.error) { message.error(r.data.error) }
                  else { message.success(`Applied! ${r.data.rows_updated} rows updated, ${r.data.entries_mapped} entries mapped, ${r.data.entries_omitted} omitted`); fetchStatus(selectedRunId) }
                } catch { message.error('Apply failed') }
                finally { setDimConsolApplyLoading(false) }
              }}>Apply</Button>
          </Space>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Fix typos and map LLM-generated dimension names to your canonical names.
            Enter your dimension names below (comma-separated), then <b>Analyze</b> to preview mappings and <b>Apply</b> to write them.
          </Paragraph>
          <div style={{ marginBottom: 8 }}>
            <Tooltip title="Your predefined dimension names (comma-separated). The LLM will map every raw dimension name from analysis results to the closest canonical name, or mark it as OMIT if irrelevant. Typos, abbreviations, and near-matches are corrected automatically. These names will appear as column headers in the Dimensions page. Default: 'Onboarding, Servicing, Retention and Value'.">
              <Text style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Canonical dimension names: ⓘ</Text>
            </Tooltip>
            <Input value={dimCanonicalInput} onChange={e => setDimCanonicalInput(e.target.value)}
              placeholder="e.g. Onboarding, Servicing, Retention and Value"
              style={{ fontSize: 12 }} />
          </div>
          {dimConsolResult?.mappings?.length > 0 && (
            <div style={{ marginTop: 8, maxHeight: 300, overflow: 'auto' }}>
              <table style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #d9d9d9' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Original</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Count</th>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>→ Canonical</th>
                  </tr>
                </thead>
                <tbody>
                  {dimConsolResult.mappings
                    .sort((a, b) => (b.count || 0) - (a.count || 0))
                    .map((m, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid #f0f0f0', background: m.canonical === 'OMIT' ? '#fff1f0' : (m.original !== m.canonical ? '#fffbe6' : '#f6ffed') }}>
                      <td style={{ padding: '3px 8px' }}>{m.original}</td>
                      <td style={{ padding: '3px 8px', color: '#999' }}>{m.count || 0}</td>
                      <td style={{ padding: '3px 8px', fontWeight: 600, color: m.canonical === 'OMIT' ? '#ff4d4f' : '#52c41a' }}>
                        {m.canonical}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ marginTop: 6, fontSize: 11, color: '#666' }}>
                <Tag color="green">{dimConsolResult.mappings.filter(m => m.canonical !== 'OMIT' && m.original === m.canonical).length} exact match</Tag>
                <Tag color="gold">{dimConsolResult.mappings.filter(m => m.canonical !== 'OMIT' && m.original !== m.canonical).length} corrected</Tag>
                <Tag color="red">{dimConsolResult.omitted || 0} omitted</Tag>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Dimension Cell Summaries + Tags (combined) */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title={<span>Dimension Cell Analysis {prereqTag('dimension_cells')}{promptEditBtn('dimension_cells', 'system', 'Cell Summaries')}{promptEditBtn('dimension_cell_tags', 'system', 'Cell Tags')}{(lastRun('dimension_cells') || lastRun('dimension_cell_tags')) && <div>{lastRun('dimension_cells') || lastRun('dimension_cell_tags')}</div>}</span>}
          style={cardStyle('dimension_cells')}
          extra={<Space>
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={dimCellLoading || dimTagsLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setDimCellLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-cells', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly, target_entity: metaTargetEntity,
                  }, { timeout: 300000 })
                  setDimCellResult(r.data)
                  message.success(`Generated ${r.data.total} cell summaries`)
                  fetchStatus(selectedRunId)
                } catch { message.error('Dimension cell analysis failed') }
                finally { setDimCellLoading(false) }
              }}>Summaries</Button>
            <Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={dimTagsLoading} disabled={!selectedRunId}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setDimTagsLoading(true)
                try {
                  const r = await api.post('/jobs/meta-analysis/dimension-cell-tags', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly, target_entity: metaTargetEntity,
                  }, { timeout: 300000 })
                  setDimTagsResult(r.data)
                  message.success(`Tagged ${r.data.total} cells`)
                  fetchStatus(selectedRunId)
                } catch { message.error('Dimension cell tagging failed') }
                finally { setDimTagsLoading(false) }
              }}>Tags</Button>
            <Button size="small" icon={<ThunderboltOutlined />}
              loading={dimCellLoading && dimTagsLoading} disabled={!selectedRunId || dimCellLoading || dimTagsLoading}
              onClick={async () => {
                if (!selectedRunId) { message.warning('Select a run first'); return }
                setDimCellLoading(true)
                setDimTagsLoading(true)
                try {
                  const r1 = await api.post('/jobs/meta-analysis/dimension-cells', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly, target_entity: metaTargetEntity,
                  }, { timeout: 300000 })
                  setDimCellResult(r1.data)
                  setDimCellLoading(false)
                  const r2 = await api.post('/jobs/meta-analysis/dimension-cell-tags', {
                    project_id: selectedProject, run_id: selectedRunId,
                    model: metaModel, max_workers: metaWorkers, target_only: dimCellTargetOnly, target_entity: metaTargetEntity,
                  }, { timeout: 300000 })
                  setDimTagsResult(r2.data)
                  message.success('Summaries + tags generated')
                  fetchStatus(selectedRunId)
                } catch { message.error('Failed') }
                finally { setDimCellLoading(false); setDimTagsLoading(false) }
              }}>Both</Button>
          </Space>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Pre-generate AI summaries and topic tags for every dimension × entity cell (excluding irrelevant score=0 posts).
            Summaries appear in the Dimensions page drawer; tags appear as filterable facets.
          </Paragraph>
          <div style={{ marginTop: 8 }}>
            <Tooltip title="When ON: only generate cell summaries and tags for the target entity selected above. Reduces LLM cost significantly if you only care about one entity. When OFF: generate for ALL entities. Default: OFF.">
              <Checkbox checked={dimCellTargetOnly} onChange={e => setDimCellTargetOnly(e.target.checked)}>
                <Text style={{ fontSize: 12 }}>Target entity only ⓘ</Text>
              </Checkbox>
            </Tooltip>
          </div>
          <Space style={{ marginTop: 8 }}>
            {dimCellResult && (
              <Tag color="green" style={{ fontSize: 10 }}>
                Summaries: {dimCellResult.saved_as ? `Saved` : `${dimCellResult.total} cells`}
              </Tag>
            )}
            {dimTagsResult && (
              <Tag color="green" style={{ fontSize: 10 }}>
                Tags: {dimTagsResult.saved_as ? `Saved` : `${dimTagsResult.total} cells`}
              </Tag>
            )}
          </Space>
        </Card>
      </div>

      {/* Batch Run */}
      <div style={{ marginTop: 16 }}>
        <Card size="small" title="Batch Run Meta-Analysis"
          extra={<Button type="primary" size="small" icon={<RocketOutlined />}
            loading={batchRunning} disabled={!selectedRunId || !batchSelected.length}
            onClick={runBatch}>Run Selected ({batchSelected.length})</Button>}>
          <Paragraph type="secondary" style={{ fontSize: 12 }}>
            Select multiple meta-analyses to run sequentially. Each will use the current LLM model and worker settings.
          </Paragraph>
          <Checkbox.Group value={batchSelected} onChange={setBatchSelected}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {BATCH_ITEMS.map(item => {
              const pKey = batchPrereqKey(item.key)
              const enabled = isMetaEnabled(pKey)
              return (
              <Checkbox key={item.key} value={item.key} disabled={batchRunning || !enabled}>
                <span style={enabled ? {} : { opacity: 0.5 }}>
                  {item.label} {!item.hasLLM && <Tag style={{ fontSize: 10 }}>no LLM</Tag>}
                  {!enabled && <Tag color="red" style={{ fontSize: 10, marginLeft: 4 }}>Requires: {missingSteps(pKey).join(', ')}</Tag>}
                </span>
              </Checkbox>
              )
            })}
          </Checkbox.Group>
          <div style={{ marginTop: 8 }}>
            <Button size="small" disabled={batchRunning}
              onClick={() => setBatchSelected(BATCH_ITEMS.map(b => b.key))}>Select All</Button>
            <Button size="small" style={{ marginLeft: 8 }} disabled={batchRunning}
              onClick={() => setBatchSelected([])}>Clear</Button>
          </div>
          <div style={{ marginTop: 8 }}>
            <Space>
              <Tooltip title="Controls which entities appear in the batch heatmap generation. 'All Entities' generates heatmaps for every entity found in the data. 'Target Only' generates heatmaps only for the project's target entity, saving LLM cost. Default: All Entities.">
                <Text type="secondary" style={{ fontSize: 11 }}>Heatmap entity scope: ⓘ</Text>
              </Tooltip>
              <Select size="small" style={{ width: 140 }} value={heatmapEntityScope} onChange={setHeatmapEntityScope}
                options={[
                  { value: 'all', label: 'All Entities' },
                  { value: 'target', label: 'Target Only' },
                ]} />
            </Space>
          </div>
          {batchProgress && (
            <div style={{ marginTop: 8 }}>
              <Progress percent={Math.round((batchProgress.completed / batchProgress.total) * 100)} size="small" />
              {batchProgress.current && <Text type="secondary" style={{ fontSize: 11 }}>Running: {batchProgress.current}</Text>}
            </div>
          )}
        </Card>
      </div>

      {/* Meta Prompt Edit Modal */}
      <Modal
        title={`Edit Prompt — ${metaPromptModal.label}`}
        open={metaPromptModal.open}
        onCancel={() => setMetaPromptModal({ open: false, metaType: '', slotKey: '', label: '' })}
        width={720}
        footer={[
          <Button key="reset" onClick={resetMetaPrompt} style={{ float: 'left' }}>
            Reset to Default
          </Button>,
          <Button key="cancel" onClick={() => setMetaPromptModal({ open: false, metaType: '', slotKey: '', label: '' })}>
            Cancel
          </Button>,
          <Button key="save" type="primary" onClick={saveMetaPrompt}>
            Save Prompt
          </Button>,
        ]}
      >
        <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
          This is the system prompt for this meta-analysis step. The user prompt (with data) is built automatically.
          Click "Reset to Default" to revert to the built-in prompt.
        </Paragraph>
        <Input.TextArea
          rows={8}
          value={metaPromptText}
          onChange={e => setMetaPromptText(e.target.value)}
          style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
        />
        {metaPromptModal.metaType && metaPrompts[metaPromptModal.metaType]?.prompts?.[metaPromptModal.slotKey] &&
          metaPromptText.trim() !== (metaPrompts[metaPromptModal.metaType]?.prompts?.[metaPromptModal.slotKey]?.default || '').trim() && (
          <Tag color="orange" style={{ marginTop: 8 }}>Modified from default</Tag>
        )}
      </Modal>
    </div>
  )
}

// =====================================================
// Data Upload Tab
// =====================================================
function DataUploadTab({ selectedProject, loadJobs }) {
  const [uploadLoading, setUploadLoading] = useState(false)
  const [result, setResult] = useState(null)
  const fileRef = useRef(null)

  const handleUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    if (!selectedProject) { message.warning('Select a project first'); return }

    setUploadLoading(true)
    setResult(null)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const res = await api.post(`/upload/upload?project_id=${selectedProject}`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      setResult(res.data)
      message.success(`Imported ${res.data.imported} posts (${res.data.skipped} skipped)`)
      if (loadJobs) loadJobs()
    } catch (err) {
      message.error(err.response?.data?.detail || 'Upload failed')
    }
    setUploadLoading(false)
  }

  return (
    <div>
      {!selectedProject && (
        <Alert message="Select a project in the Projects tab first" type="warning" showIcon style={{ marginBottom: 16 }} />
      )}

      <Card title="Upload Data (CSV / JSONL)" size="small" style={{ marginBottom: 16 }}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Upload externally collected data directly. Supports CSV and JSONL formats.
          Posts are de-duplicated by source URL.
        </Paragraph>

        <Space direction="vertical" size={12}>
          <Button type="primary" icon={<UploadOutlined />} loading={uploadLoading}
            onClick={() => fileRef.current?.click()} disabled={!selectedProject}>
            Upload File
          </Button>
          <input ref={fileRef} type="file" accept=".csv,.jsonl,.json" style={{ display: 'none' }} onChange={handleUpload} />

          {result && (
            <Alert type="success" showIcon
              message={`Imported ${result.imported} posts, skipped ${result.skipped} duplicates`}
              description={`Job ID: ${result.job_id}`}
            />
          )}

          <Card size="small" style={{ background: '#fafafa' }}>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>CSV Format</Text>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Required columns: <Tag>title</Tag> and/or <Tag>source_url</Tag><br/>
              Optional: <Tag>snippet</Tag> <Tag>body</Tag> <Tag>author</Tag> <Tag>subreddit</Tag> <Tag>score</Tag> <Tag>num_comments</Tag> <Tag>source_created_date</Tag> <Tag>market</Tag> <Tag>source_type</Tag>
            </Paragraph>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>JSONL Format</Text>
            <Paragraph type="secondary" style={{ fontSize: 12 }}>
              One JSON object per line with the same fields as CSV.
            </Paragraph>
          </Card>
        </Space>
      </Card>
    </div>
  )
}

// =====================================================
// Main Config Page
// =====================================================
export default function Config() {
  const { projectId: contextProjectId, setProjectId: setContextProjectId, refreshRuns: refreshHeaderRuns, refreshProjects: refreshHeaderProjects, runId: contextRunId, setHelpContext } = useOutletContext()
  const [projects, setProjects] = useState([])
  const [jobs, setJobs] = useState([])
  const [selectedProject, setSelectedProjectLocal] = useState(() => {
    // Initialize from context (header selector) if available, else localStorage
    if (contextProjectId) return contextProjectId
    const saved = localStorage.getItem('selectedProjectId')
    return saved ? Number(saved) : null
  })
  const [activeTab, setActiveTab] = useState(() => {
    const saved = sessionStorage.getItem('config_activeTab')
    // Migrate old tab keys
    if (saved === 'sources' || saved === 'pipeline') return 'datasets'
    return saved || 'projects'
  })
  const pollRef = useRef(null)

  // Bidirectional sync: when header project changes, update Config
  useEffect(() => {
    if (contextProjectId && contextProjectId !== selectedProject) {
      setSelectedProjectLocal(contextProjectId)
    }
  }, [contextProjectId])

  // Wrap setter to sync both local + header
  const setSelectedProject = useCallback((id) => {
    setSelectedProjectLocal(id)
    if (id != null) localStorage.setItem('selectedProjectId', String(id))
    if (setContextProjectId) setContextProjectId(id)
  }, [setContextProjectId])

  // Persist tab selection across refreshes + update help context
  useEffect(() => {
    sessionStorage.setItem('config_activeTab', activeTab)
    if (setHelpContext) setHelpContext(prev => {
      if (prev.configTab === activeTab) return prev
      return { ...prev, configTab: activeTab }
    })
  }, [activeTab])

  // Clean up help context on unmount
  useEffect(() => {
    return () => { if (setHelpContext) setHelpContext({}) }
  }, [])

  const loadProjects = () => {
    api.get('/projects').then(res => {
      setProjects(res.data)
      if (res.data.length > 0 && !selectedProject) setSelectedProject(res.data[0].id)
    }).catch(() => {})
    // Also refresh the header's project dropdown so names stay in sync
    if (refreshHeaderProjects) refreshHeaderProjects()
  }

  const loadJobs = useCallback(() => {
    const params = selectedProject ? { project_id: selectedProject } : {}
    api.get('/jobs', { params }).then(res => setJobs(res.data)).catch(() => {})
  }, [selectedProject])

  useEffect(() => { loadProjects() }, [])
  useEffect(() => { if (selectedProject) loadJobs() }, [selectedProject, loadJobs])

  // Poll jobs that are in-progress
  useEffect(() => {
    const hasActive = jobs.some(j =>
      ['pending', 'discovering', 'fetching', 'filtering', 'scraping', 'running', 'combining'].includes(j.status)
    )
    if (hasActive) {
      pollRef.current = setInterval(loadJobs, 3000)
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current) }
  }, [jobs, loadJobs])

  const projectLabel = projects.find(p => p.id === selectedProject)?.name || 'None'

  const tabItems = [
    {
      key: 'projects',
      label: 'Projects',
      children: (
        <ProjectsTab
          projects={projects} loadProjects={loadProjects}
          selectedProject={selectedProject} setSelectedProject={setSelectedProject}
        />
      ),
    },
    {
      key: 'datasets',
      label: `Datasets (${jobs.length})`,
      children: <DatasetsTab jobs={jobs} loadJobs={loadJobs} selectedProject={selectedProject} projects={projects} setHelpContext={setHelpContext} />,
    },
    {
      key: 'tags',
      label: 'Tags',
      children: <TagsTab selectedProject={selectedProject} jobs={jobs} />,
    },
    {
      key: 'analysis',
      label: 'Analysis',
      children: <AnalysisTab selectedProject={selectedProject} projects={projects} loadProjects={loadProjects} jobs={jobs} />,
    },
    {
      key: 'meta',
      label: 'Meta-Analysis',
      children: <MetaAnalysisConfigTab selectedProject={selectedProject} contextProjectId={contextProjectId} contextRunId={contextRunId} />,
    },
    {
      key: 'upload',
      label: 'Upload Data',
      children: <DataUploadTab selectedProject={selectedProject} loadJobs={loadJobs} />,
    },
  ]

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>Configuration</span>
        <Space>
          <Text type="secondary">Active Project:</Text>
          <Select
            placeholder="Select Project" style={{ width: 200 }}
            value={selectedProject} onChange={setSelectedProject}
            options={projects.map(p => ({ value: p.id, label: p.name }))}
          />
        </Space>
      </div>

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={tabItems}
        type="card"
      />
    </div>
  )
}
