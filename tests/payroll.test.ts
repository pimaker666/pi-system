import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  calcPayroll,
  countWeekdays,
  calcAttendanceDeduction,
  diffPayrollCommissions,
} from '../src/lib/payroll.ts'

test('calcPayroll 应发=底薪+提成+奖金-考勤扣款', () => {
  const r = calcPayroll({
    base_salary: 5000,
    commission: 1000,
    bonus: 500,
    attendance_deduction: 227.27,
    other_deduction: 100,
    social_insurance: 500,
    housing_fund: 300,
    tax: 200,
  })
  assert.equal(r.gross, 6272.73)
  assert.equal(r.totalDeduction, 1100)
  assert.equal(r.net, 5172.73)
})

test('calcPayroll 空值字段按 0 处理', () => {
  const r = calcPayroll({
    base_salary: 0,
    commission: 0,
    bonus: 0,
    attendance_deduction: 0,
    other_deduction: 0,
    social_insurance: 0,
    housing_fund: 0,
    tax: 0,
  })
  assert.deepEqual(r, { gross: 0, totalDeduction: 0, net: 0 })
})

test('countWeekdays 2026-10 有 22 个工作日（1 日周四、31 日周六）', () => {
  assert.equal(countWeekdays('2026-10'), 22)
})

test('countWeekdays 2026-11 有 21 个工作日', () => {
  assert.equal(countWeekdays('2026-11'), 21)
})

test('countWeekdays 兼容带日期的期间字符串', () => {
  assert.equal(countWeekdays('2026-10-29'), 22)
})

test('满勤天数为空或 <=0 时不扣款', () => {
  assert.equal(calcAttendanceDeduction(5000, null, 10), 0)
  assert.equal(calcAttendanceDeduction(5000, 0, 10), 0)
})

test('出勤满勤时不扣款', () => {
  assert.equal(calcAttendanceDeduction(5000, 22, 22), 0)
  assert.equal(calcAttendanceDeduction(5000, 22, 23), 0)
})

test('缺勤 1 天扣款=底薪/满勤天数（四舍五入 2 位）', () => {
  assert.equal(calcAttendanceDeduction(5000, 22, 21), 227.27)
})

test('缺勤半天按 0.5 天计（与考勤表口径一致）', () => {
  assert.equal(calcAttendanceDeduction(5000, 22, 21.5), 113.64)
})

test('diffPayrollCommissions 只输出有变化的行，金额按分四舍五入', () => {
  const diff = diffPayrollCommissions(
    [
      { item_id: 'a', profile_id: 'p1', employee_name: '陈宇恒', commission: 0 },
      { item_id: 'b', profile_id: 'p2', employee_name: '陈泽彬', commission: 120.456 },
      { item_id: 'c', profile_id: 'p3', employee_name: '持平', commission: 88.8 },
    ],
    new Map([
      ['p1', 9.0189999],
      ['p2', 120.46],
      ['p3', 88.8],
    ]),
  )
  assert.deepEqual(diff.changes, [
    { item_id: 'a', employee_name: '陈宇恒', current_commission: 0, next_commission: 9.02, delta: 9.02 },
  ])
  assert.equal(diff.currentTotal, 209.26)
  assert.equal(diff.nextTotal, 218.28)
  assert.equal(diff.totalDelta, 9.02)
  assert.equal(diff.noAccountCount, 0)
})

test('diffPayrollCommissions 差值小于 1 分视为无变化', () => {
  const diff = diffPayrollCommissions(
    [{ item_id: 'a', profile_id: 'p1', employee_name: '甲', commission: 100 }],
    new Map([['p1', 100.004]]),
  )
  assert.equal(diff.changes.length, 0)
  assert.equal(diff.totalDelta, 0)
})

test('diffPayrollCommissions 跳过无账号人员且不计入合计', () => {
  const diff = diffPayrollCommissions(
    [
      { item_id: 'a', profile_id: null, employee_name: '临时工', commission: 500 },
      { item_id: 'b', profile_id: 'p1', employee_name: '甲', commission: 10 },
    ],
    new Map(),
  )
  assert.equal(diff.noAccountCount, 1)
  assert.equal(diff.changes.length, 1)
  assert.deepEqual(diff.changes[0], {
    item_id: 'b',
    employee_name: '甲',
    current_commission: 10,
    next_commission: 0,
    delta: -10,
  })
  assert.equal(diff.currentTotal, 10)
  assert.equal(diff.nextTotal, 0)
  assert.equal(diff.totalDelta, -10)
})
