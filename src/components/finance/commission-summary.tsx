import {
  formatCommissionAmount,
  type CommissionSummaryTotal,
} from '@/lib/business-order-commission'

export function CommissionSummary({
  totals,
  showSalesperson = true,
  showSupervisorShares = false,
}: {
  /** 服务端按「收益人 + 结清归属月」预先汇总好的行，组件只负责渲染。 */
  totals: CommissionSummaryTotal[]
  showSalesperson?: boolean
  /** 是否单列主管分成收益人行（财务已结清总览用；「我的提成」有独立分成区块）。 */
  showSupervisorShares?: boolean
}) {
  return (
    <section className="space-y-3 rounded-md border bg-card p-4">
      <div>
        <h2 className="font-semibold">已结清提成总览</h2>
        <p className="text-sm text-muted-foreground">
          {showSupervisorShares
            ? '按结清归属月统计产品提成（业务员实得）、运费提成与主管分成；split 模式的主管分成单独归到主管名下。'
            : '按结清归属月统计产品提成（业务员实得）与运费提成。'}
        </p>
      </div>
      {totals.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">暂无已结清提成</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr>
                {showSalesperson && <th className="px-3 py-2 font-medium">收益人</th>}
                <th className="px-3 py-2 font-medium">结清月份</th>
                <th className="px-3 py-2 text-right font-medium">产品提成（实得）</th>
                <th className="px-3 py-2 text-right font-medium">运费提成</th>
                {showSupervisorShares && <th className="px-3 py-2 text-right font-medium">主管分成</th>}
                <th className="px-3 py-2 text-right font-medium">总提成</th>
              </tr>
            </thead>
            <tbody>
              {totals.map((total) => (
                <tr key={`${total.salespersonName}-${total.period}`} className="border-b last:border-0">
                  {showSalesperson && <td className="px-3 py-2">{total.salespersonName}</td>}
                  <td className="px-3 py-2 tabular-nums">{total.period}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatCommissionAmount(total.productAmount)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatCommissionAmount(total.freightAmount)}</td>
                  {showSupervisorShares && (
                    <td className="px-3 py-2 text-right tabular-nums">{formatCommissionAmount(total.supervisorAmount)}</td>
                  )}
                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                    {formatCommissionAmount(
                      total.productAmount + total.freightAmount + (showSupervisorShares ? total.supervisorAmount : 0),
                    )}
                    {total.missingRateCount > 0 && (
                      <span className="ml-2 text-xs font-normal text-amber-600">{total.missingRateCount} 行美元订单未计入</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
