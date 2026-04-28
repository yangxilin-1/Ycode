/**
 * TaskService — Ycode Desktop runtime task storage.
 *
 * Tasks are stored under the Ycode desktop data directory:
 *   <YCODE_DATA_DIR or app data>/tasks/<task_list_id>/*.json
 */

import * as fs from 'fs/promises'
import * as path from 'path'
import { getAppDataDir } from '../utils/paths.js'

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type TaskInfo = {
  id: string
  subject: string
  description: string
  activeForm?: string
  owner?: string
  status: TaskStatus
  blocks: string[]
  blockedBy: string[]
  metadata?: Record<string, unknown>
  taskListId: string
}

export type TaskWriteInput = {
  id?: string
  subject: string
  description?: string
  activeForm?: string
  owner?: string
  status: TaskStatus
  blocks?: string[]
  blockedBy?: string[]
  metadata?: Record<string, unknown>
}

export type TaskListSummary = {
  id: string
  taskCount: number
  completedCount: number
  inProgressCount: number
  pendingCount: number
}

export class TaskService {
  private getConfigDir(): string {
    return process.env.YCODE_DATA_DIR || getAppDataDir()
  }

  private getTasksDir(): string {
    return path.join(this.getConfigDir(), 'tasks')
  }

  private sanitizeTaskListId(taskListId: string): string {
    return taskListId.replace(/[^a-zA-Z0-9_-]/g, '-')
  }

  private sanitizeTaskId(taskId: string): string {
    return taskId.replace(/[^a-zA-Z0-9_-]/g, '-')
  }

  /** 列出所有 task list (目录) */
  async listTaskLists(): Promise<TaskListSummary[]> {
    const tasksDir = this.getTasksDir()
    try {
      const entries = await fs.readdir(tasksDir, { withFileTypes: true })
      const results: TaskListSummary[] = []

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const tasks = await this.getTasksForList(entry.name)
        if (tasks.length === 0) continue

        results.push({
          id: entry.name,
          taskCount: tasks.length,
          completedCount: tasks.filter((t) => t.status === 'completed').length,
          inProgressCount: tasks.filter((t) => t.status === 'in_progress').length,
          pendingCount: tasks.filter((t) => t.status === 'pending').length,
        })
      }

      return results
    } catch (err: any) {
      if (err.code === 'ENOENT') return []
      throw err
    }
  }

  /** 获取指定 task list 的所有任务 */
  async getTasksForList(taskListId: string): Promise<TaskInfo[]> {
    const safeTaskListId = this.sanitizeTaskListId(taskListId)
    const listDir = path.join(this.getTasksDir(), safeTaskListId)
    try {
      const entries = await fs.readdir(listDir)
      const tasks: TaskInfo[] = []

      for (const filename of entries) {
        if (!filename.endsWith('.json')) continue
        try {
          const raw = await fs.readFile(path.join(listDir, filename), 'utf-8')
          const data = JSON.parse(raw)
          const task = this.parseTaskFile(data, safeTaskListId)
          if (task) tasks.push(task)
        } catch {
          // skip unparseable files
        }
      }

      // Sort by numeric ID
      return tasks.sort((a, b) => {
        const numA = parseInt(a.id, 10)
        const numB = parseInt(b.id, 10)
        if (!isNaN(numA) && !isNaN(numB)) return numA - numB
        return a.id.localeCompare(b.id)
      })
    } catch (err: any) {
      if (err.code === 'ENOENT') return []
      throw err
    }
  }

  /** 列出所有任务（跨所有 task list） */
  async listTasks(): Promise<TaskInfo[]> {
    const taskLists = await this.listTaskLists()
    const allTasks: TaskInfo[] = []
    for (const list of taskLists) {
      const tasks = await this.getTasksForList(list.id)
      allTasks.push(...tasks)
    }
    return allTasks
  }

  /** 获取单个任务详情 */
  async getTask(taskListId: string, taskId: string): Promise<TaskInfo | null> {
    const tasks = await this.getTasksForList(taskListId)
    return tasks.find((t) => t.id === taskId) || null
  }

  /** Replace all tasks in a task list, used by the native TodoWrite tool. */
  async replaceTasksForList(taskListId: string, tasks: TaskWriteInput[]): Promise<TaskInfo[]> {
    const safeTaskListId = this.sanitizeTaskListId(taskListId)
    const listDir = path.join(this.getTasksDir(), safeTaskListId)

    await this.resetTaskList(safeTaskListId)
    await fs.mkdir(listDir, { recursive: true })

    const written: TaskInfo[] = []
    for (let index = 0; index < tasks.length; index++) {
      const input = tasks[index]!
      const id = input.id?.trim() || String(index + 1)
      const task: TaskInfo = {
        id,
        subject: input.subject,
        description: input.description || '',
        activeForm: input.activeForm,
        owner: input.owner,
        status: input.status,
        blocks: input.blocks ?? [],
        blockedBy: input.blockedBy ?? [],
        metadata: input.metadata,
        taskListId: safeTaskListId,
      }
      const fileName = `${this.sanitizeTaskId(id) || index + 1}.json`
      await fs.writeFile(path.join(listDir, fileName), JSON.stringify(task, null, 2), 'utf-8')
      written.push(task)
    }

    return written
  }

  /** Clear persisted tasks for a completed task list. */
  async resetTaskList(taskListId: string): Promise<void> {
    const listDir = path.join(this.getTasksDir(), this.sanitizeTaskListId(taskListId))
    let entries: string[]
    try {
      entries = await fs.readdir(listDir)
    } catch (err: any) {
      if (err.code === 'ENOENT') return
      throw err
    }

    await Promise.all(
      entries
        .filter((filename) => filename.endsWith('.json') && !filename.startsWith('.'))
        .map((filename) => fs.rm(path.join(listDir, filename), { force: true })),
    )
  }

  /** 解析单个任务文件 — Ycode Desktop task JSON */
  private parseTaskFile(data: any, taskListId: string): TaskInfo | null {
    if (!data || typeof data !== 'object') return null
    if (!data.id || !data.subject) return null

    // Skip internal tasks
    if (data.metadata?._internal) return null

    return {
      id: String(data.id),
      subject: data.subject || '',
      description: data.description || '',
      activeForm: data.activeForm,
      owner: data.owner,
      status: (['pending', 'in_progress', 'completed'].includes(data.status)
        ? data.status
        : 'pending') as TaskStatus,
      blocks: Array.isArray(data.blocks) ? data.blocks : [],
      blockedBy: Array.isArray(data.blockedBy) ? data.blockedBy : [],
      metadata: data.metadata,
      taskListId,
    }
  }
}

export const taskService = new TaskService()
