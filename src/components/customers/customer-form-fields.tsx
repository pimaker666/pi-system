'use client'

import { useState, useTransition, useEffect, useId, useRef, type ChangeEvent, type DragEvent } from 'react'
import { toast } from 'sonner'
import { ImageIcon, Loader2, MapPin, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ImageAttachmentTile } from '@/components/shared/image-attachment-items'
import { createCustomer, checkCustomerDuplicates, listCustomerAcquisitionShops, updateCustomer } from '@/lib/actions/customers'
import { duplicateMatchLabels, requiresDuplicateCreationApproval, type DuplicateCustomerMatch } from '@/lib/customer-duplicates'
import { checkCustomerEmail, checkCustomerPhone } from '@/lib/customer-contact-validation'
import {
  getImageAssetMeta,
  registerImageAssetMeta,
  renameImageAsset,
} from '@/lib/actions/image-assets'
import type { ImageAssetMetaMap } from '@/lib/image-assets'
import { parseCustomerText } from '@/lib/parse-customer'
import { CountryFlag } from '@/components/shared/country-flag'
import { useImageUpload } from '@/lib/hooks/use-image-upload'
import { useFilePaste } from '@/lib/hooks/use-file-drop'
import { usePostalLookup, type PostalResult } from '@/hooks/use-postal-lookup'
import { storagePathFromPublicUrl } from '@/lib/supabase/image'
import type { Customer, CustomerAcquisitionShop, CustomerGroup } from '@/types'

type AcquisitionShopOptions = { status: 'loading' | 'error' } | {
  status: 'ready'
  shops: CustomerAcquisitionShop[]
}

const NO_GROUP = '__none__'
const MAX_LOGO_SIZE = 20 * 1024 * 1024

interface CustomerFormProps {
  customer?: Customer
  groups: CustomerGroup[]
  onSuccess?: (id?: string, createdCustomer?: Customer) => void
}

interface FormState {
  name: string
  company: string
  contact_person: string
  country: string
  brand_name: string
  email: string
  phone: string
  address: string
  city: string
  state: string
  postal_code: string
  remarks: string
}

export function CustomerFormFields({ customer, groups, onSuccess }: CustomerFormProps) {
  const [pending, startTransition] = useTransition()
  const [groupId, setGroupId] = useState(customer?.group_id ?? NO_GROUP)
  const savedShopId = customer?.acquisition_shop_id ?? ''
  const [acquisitionShopId, setAcquisitionShopId] = useState(savedShopId)
  const [acquisitionShops, setAcquisitionShops] = useState<AcquisitionShopOptions>({ status: 'loading' })
  const [shopLoadAttempt, setShopLoadAttempt] = useState(0)
  const acquisitionFieldId = useId()
  const [logoUrls, setLogoUrls] = useState(
    customer?.logo_urls?.length ? customer.logo_urls : customer?.logo_url ? [customer.logo_url] : [],
  )
  const [draggingLogo, setDraggingLogo] = useState(false)
  const [logoMeta, setLogoMeta] = useState<ImageAssetMetaMap>({})
  const { upload: uploadLogo, uploading } = useImageUpload({ bucket: 'customer-assets', folder: 'customer-logos' })
  const logoInputRef = useRef<HTMLInputElement>(null)
  const { pasteRef: logoPasteRef } = useFilePaste({
    onFiles: uploadLogoFiles,
    disabled: uploading || pending || logoUrls.length >= 10,
  })

  const [form, setForm] = useState<FormState>({
    name: customer?.name ?? '',
    company: customer?.company ?? '',
    contact_person: customer?.contact_person ?? '',
    country: customer?.country ?? '',
    brand_name: customer?.brand_name ?? '',
    email: customer?.email ?? '',
    phone: customer?.phone ?? '',
    address: customer?.address ?? '',
    city: customer?.city ?? '',
    state: customer?.state ?? '',
    postal_code: customer?.postal_code ?? '',
    remarks: customer?.remarks ?? '',
  })

  const [duplicateMatches, setDuplicateMatches] = useState<DuplicateCustomerMatch[]>([])
  const [duplicateChecking, setDuplicateChecking] = useState(false)
  const [allowDuplicateSubmit, setAllowDuplicateSubmit] = useState(false)
  const [showPaste, setShowPaste] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [showCitySuggestions, setShowCitySuggestions] = useState(false)
  const [showPostalSuggestions, setShowPostalSuggestions] = useState(false)
  const cityRef = useRef<HTMLDivElement>(null)
  const postalRef = useRef<HTMLDivElement>(null)

  const { cityResults, postalResults, lookupByCity, lookupByPostal, parseAddress, resolvePostalByCity, clearResults } =
    usePostalLookup({ country: form.country })

  function update(field: keyof FormState, value: string) {
    if (field === 'name' || field === 'email' || field === 'phone' || field === 'country') {
      setAllowDuplicateSubmit(false)
      setDuplicateMatches([])
    }
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  useEffect(() => {
    // 弹窗每次打开时重新加载，不使用客户页面的目录快照。
    let cancelled = false
    listCustomerAcquisitionShops().then(
      (result) => {
        if (cancelled) return
        setAcquisitionShops(result.ok ? { status: 'ready', shops: result.shops } : { status: 'error' })
      },
      () => {
        if (!cancelled) setAcquisitionShops({ status: 'error' })
      },
    )
    return () => { cancelled = true }
  }, [shopLoadAttempt])

  // 同国同名或完整联系方式相同才要求确认。
  useEffect(() => {
    if (customer) return
    const name = form.name.trim()
    const email = form.email.trim()
    const phone = form.phone.trim()
    if (!name && !email && phone.replace(/\D/g, '').length < 7) {
      setDuplicateMatches([])
      setDuplicateChecking(false)
      return
    }
    let cancelled = false
    setDuplicateChecking(true)
    const timer = setTimeout(async () => {
      const result = await checkCustomerDuplicates({ name, email, phone, country: form.country })
      if (cancelled) return
      setDuplicateChecking(false)
      if (result.ok) {
        setDuplicateMatches(result.duplicates ?? [])
      }
    }, 500)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [customer, form.name, form.email, form.phone, form.country])

  // Auto-lookup when city changes
  function handleCityChange(value: string) {
    update('city', value)
    if (value.length >= 2 && form.country) {
      lookupByCity(value)
      setShowCitySuggestions(true)
    } else {
      setShowCitySuggestions(false)
    }
  }

  // Auto-lookup when postal code changes
  function handlePostalChange(value: string) {
    update('postal_code', value)
    if (value.length >= 3 && form.country) {
      lookupByPostal(value)
      setShowPostalSuggestions(true)
    } else {
      setShowPostalSuggestions(false)
    }
  }

  // Select a suggestion from city lookup -> fill postal code
  function selectCitySuggestion(result: PostalResult) {
    setForm((prev) => ({
      ...prev,
      city: result.place_name,
      postal_code: result.postal_code,
      state: result.state_name || prev.state,
    }))
    setShowCitySuggestions(false)
    clearResults()
  }

  // Select a suggestion from postal lookup -> fill city/state
  function selectPostalSuggestion(result: PostalResult) {
    setForm((prev) => ({
      ...prev,
      postal_code: result.postal_code,
      city: result.place_name,
      state: result.state_name || prev.state,
    }))
    setShowPostalSuggestions(false)
    clearResults()
  }

  // Auto-detect postal code from address field on blur
  async function handleAddressBlur() {
    if (!form.address || form.postal_code) return
    const result = await parseAddress(form.address)
    if (result?.postal_code) {
      setForm((prev) => ({
        ...prev,
        postal_code: result.postal_code || prev.postal_code,
        city: result.city || prev.city,
        state: result.state || prev.state,
      }))
      toast.success('已从地址中识别邮编')
    }
  }

  // Close suggestions on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (cityRef.current && !cityRef.current.contains(e.target as Node)) {
        setShowCitySuggestions(false)
      }
      if (postalRef.current && !postalRef.current.contains(e.target as Node)) {
        setShowPostalSuggestions(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  // Logo 名称与上传时间存在 image_asset_meta；没登记过的历史 Logo 显示默认名与「未记录」。
  useEffect(() => {
    const paths = logoUrls
      .map((url) => storagePathFromPublicUrl(url, 'customer-assets'))
      .filter((path): path is string => Boolean(path))
    if (paths.length === 0) {
      setLogoMeta({})
      return
    }
    let cancelled = false
    void getImageAssetMeta({ bucket: 'customer-assets', paths }).then((result) => {
      if (!cancelled) setLogoMeta(result.meta)
    })
    return () => {
      cancelled = true
    }
  }, [logoUrls])

  function handleRecognize() {
    const parsed = parseCustomerText(pasteText)
    const keys = Object.keys(parsed) as (keyof typeof parsed)[]
    if (keys.length === 0) {
      toast.error('未识别到任何信息，请检查粘贴内容')
      return
    }
    if ((['name', 'email', 'phone', 'country'] as const).some((key) => parsed[key] && parsed[key] !== form[key])) {
      setAllowDuplicateSubmit(false)
      setDuplicateMatches([])
    }
    setForm((prev) => {
      const next = { ...prev }
      for (const k of keys) {
        const v = parsed[k]
        if (v && k in next) (next as Record<string, string>)[k] = v
      }
      return next
    })
    toast.success(`已识别并填入：${keys.length} 项`)

    // Auto-match postal code from the recognized city when none was parsed.
    if (!parsed.postal_code && parsed.city && parsed.country) {
      void resolvePostalByCity(parsed.city, parsed.country, parsed.state).then((result) => {
        if (!result?.postal_code) return
        setForm((prev) => ({
          ...prev,
          postal_code: prev.postal_code || result.postal_code,
          city: result.place_name || prev.city,
          state: prev.state || result.state_name || '',
        }))
        toast.success('已自动匹配邮编')
      })
    }
  }

  async function uploadLogoFiles(files: FileList | File[]) {
    const selected = Array.from(files)
    if (!selected.length) return
    if (logoUrls.length + selected.length > 10) {
      toast.error('最多上传 10 张 Logo')
      return
    }
    const invalid = selected.find(
      (file) => !['image/jpeg', 'image/png'].includes(file.type) || file.size > MAX_LOGO_SIZE,
    )
    if (invalid) {
      toast.error(`${invalid.name} 不是 JPEG/PNG 或超过 20MB`)
      return
    }

    try {
      const uploadedUrls: string[] = []
      for (const file of selected) uploadedUrls.push(await uploadLogo(file))
      const metaItems = uploadedUrls
        .map((url, index) => {
          const path = storagePathFromPublicUrl(url, 'customer-assets')
          const name = selected[index]?.name.trim()
          return path && name ? { path, name } : null
        })
        .filter((item): item is { path: string; name: string } => item !== null)
      if (metaItems.length > 0) {
        await registerImageAssetMeta({ bucket: 'customer-assets', items: metaItems })
      }
      setLogoUrls((current) => [...current, ...uploadedUrls])
      toast.success(`已上传 ${uploadedUrls.length} 张 Logo`)
    } catch {
      toast.error('Logo 上传失败，请稍后重试')
    }
  }

  function handleLogo(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    void uploadLogoFiles(files)
  }

  function handleLogoDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDraggingLogo(false)
    void uploadLogoFiles(event.dataTransfer.files)
  }

  function removeLogo(url: string) {
    setLogoUrls((current) => current.filter((item) => item !== url))
  }

  async function renameLogo(url: string, name: string) {
    const path = storagePathFromPublicUrl(url, 'customer-assets')
    if (!path) return { ok: false, error: 'Logo 地址无法识别，无法改名' }
    const uploadedAt = logoMeta[path]?.uploadedAt ?? null
    const result = await renameImageAsset({
      bucket: 'customer-assets',
      path,
      name,
      uploadedAt,
    })
    if (result.ok) {
      setLogoMeta((current) => ({ ...current, [path]: { displayName: name, uploadedAt } }))
    }
    return result
  }

  const emailCheck = checkCustomerEmail(form.email)
  const phoneCheck = checkCustomerPhone(form.phone, form.country)
  const needsDuplicateApproval = duplicateMatches.some(requiresDuplicateCreationApproval)
  const shopGroups = new Map<string | null, { label: string; shops: CustomerAcquisitionShop[] }>()
  let savedShop: CustomerAcquisitionShop | undefined
  if (acquisitionShops.status === 'ready') {
    for (const shop of acquisitionShops.shops) {
      if (shop.id === savedShopId) savedShop = shop
      if (!shop.is_active) continue
      const group = shopGroups.get(shop.group_id) ?? { label: shop.group_name ?? '未分组', shops: [] }
      group.shops.push(shop)
      shopGroups.set(shop.group_id, group)
    }
  }
  const acquisitionShopsUnavailable = acquisitionShops.status !== 'ready' || shopGroups.size === 0

  function handleSubmit(formData: FormData) {
    if (!customer) {
      if (acquisitionShopsUnavailable || !acquisitionShopId) {
        toast.error(acquisitionShopsUnavailable ? '暂无可选店铺，无法新建客户' : '请选择获客渠道')
        return
      }
      if (!form.country.trim()) {
        toast.error('请填写国家/地区')
        return
      }
      const missingEmail = !form.email.trim()
      const missingPhone = !form.phone.trim()
      if (missingEmail && missingPhone) {
        toast.error('邮箱和电话至少填写一项')
        return
      }
      if (emailCheck.error) {
        toast.error(emailCheck.error)
        return
      }
      if (phoneCheck.error) {
        toast.error(phoneCheck.error)
        return
      }
      if (needsDuplicateApproval && !allowDuplicateSubmit) {
        toast.warning('发现同国同名或联系方式相同的客户，请先确认是否继续新建')
        return
      }
      if (needsDuplicateApproval && allowDuplicateSubmit) {
        formData.set('duplicate_confirmed', '1')
      }
    }

    formData.set('group_id', groupId === NO_GROUP ? '' : groupId)
    if (!customer || (acquisitionShops.status === 'ready' && acquisitionShopId !== savedShopId)) {
      formData.set('acquisition_shop_id', acquisitionShopId)
    }
    if (customer) {
      const customerId = customer.id
      startTransition(async () => {
        const result = await updateCustomer(customerId, formData)
        if (result.ok) {
          toast.success('客户已更新')
          onSuccess?.(result.id, result.customer)
        } else {
          const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
          toast.error(firstFieldError ?? result.error ?? '保存失败')
        }
      })
      return
    }
    startTransition(async () => {
      const result = await createCustomer(formData)
      if (result.ok) {
        if (result.pendingApproval) {
          toast.success(result.message ?? '查重命中，已提交管理员审批')
          setDuplicateMatches([])
          setAllowDuplicateSubmit(false)
        } else {
          toast.success('客户已创建')
        }
        onSuccess?.(result.id, result.customer)
      } else {
        if (result.requiresDuplicateConfirm) {
          setDuplicateMatches(result.duplicates ?? [])
          setAllowDuplicateSubmit(false)
          toast.warning(result.error ?? '发现重复客户，请确认后继续新建（需管理员审批）')
          return
        }
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '保存失败')
      }
    })
  }

  return (
    <form
      action={handleSubmit}
      className="space-y-4"
      onSubmit={(event) => event.stopPropagation()}
    >
      <div className="space-y-2 rounded-md border border-dashed bg-muted/30 p-3">
        <div className="flex items-center justify-between">
          <Label className="flex items-center gap-1.5 text-sm">
            <Sparkles className="h-4 w-4" />
            智能识别
          </Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowPaste((v) => !v)}
          >
            {showPaste ? '收起' : '粘贴一段信息自动填入'}
          </Button>
        </div>
        {showPaste && (
          <div className="space-y-2">
            <Textarea
              rows={5}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={
                '把客户的完整信息粘贴到这里，例如：\n公司: ABC Trading Co., Ltd.\n联系人: John Smith\n邮箱: john@abc.com\n电话: +1 555 123 4567\n地址: 123 Main Street, New York, NY 10001, USA'
              }
            />
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={handleRecognize}>
                识别并填入
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPasteText('')}
              >
                清空
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              识别后请核对下方字段，可手动修改。支持自动识别邮编。
            </p>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="name">客户名称 *</Label>
          <Input
            id="name"
            name="name"
            value={form.name}
            onChange={(e) => update('name', e.target.value)}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="company">公司</Label>
          <Input
            id="company"
            name="company"
            value={form.company}
            onChange={(e) => update('company', e.target.value)}
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="brand_name">品牌名字</Label>
        <Input
          id="brand_name"
          name="brand_name"
          value={form.brand_name}
          onChange={(e) => update('brand_name', e.target.value)}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="contact_person">联系人</Label>
          <Input
            id="contact_person"
            name="contact_person"
            value={form.contact_person}
            onChange={(e) => update('contact_person', e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="country" className="flex items-center gap-1.5">
            国家/地区 {!customer && '*'}
            <CountryFlag country={form.country} />
          </Label>
          <Input
            id="country"
            name="country"
            value={form.country}
            onChange={(e) => update('country', e.target.value)}
            required={!customer}
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="logo">上传 Logo</Label>
        <Input type="hidden" name="logo_urls" value={JSON.stringify(logoUrls)} />
        <div
          ref={logoPasteRef}
          className={`rounded-md border border-dashed p-4 transition-colors ${
            draggingLogo ? 'border-primary bg-primary/5' : 'border-input'
          }`}
          onDragEnter={(event) => {
            event.preventDefault()
            setDraggingLogo(true)
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => setDraggingLogo(false)}
          onDrop={handleLogoDrop}
        >
          <Input
            ref={logoInputRef}
            id="logo"
            type="file"
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            multiple
            onChange={handleLogo}
            disabled={uploading || pending || logoUrls.length >= 10}
            className="sr-only"
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => logoInputRef.current?.click()}
            disabled={uploading || pending || logoUrls.length >= 10}
          >
            <ImageIcon className="mr-2 h-4 w-4" />
            选择图片
          </Button>
          <p className="mt-2 text-xs text-muted-foreground">支持拖放、粘贴或选择多张 JPEG/PNG，单张不超过 20MB，最多 10 张。</p>
        </div>
        {uploading && <p className="flex items-center gap-1 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />正在上传…</p>}
        {logoUrls.length > 0 && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {logoUrls.map((url, index) => {
              const path = storagePathFromPublicUrl(url, 'customer-assets')
              const meta = path ? logoMeta[path] : undefined
              return (
                <ImageAttachmentTile
                  key={url}
                  src={url}
                  name={meta?.displayName ?? `Logo ${index + 1}`}
                  uploadedAt={meta?.uploadedAt ?? null}
                  disabled={pending || uploading}
                  onRename={(nextName) => renameLogo(url, nextName)}
                  onRemove={() => removeLogo(url)}
                  removeLabel={`删除 Logo ${index + 1}`}
                />
              )
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="email">邮箱</Label>
          <Input
            id="email"
            name="email"
            type="email"
            value={form.email}
            onChange={(e) => update('email', e.target.value)}
            placeholder="name@company.com"
          />
          {!customer && form.email.trim() && emailCheck.error && (
            <p className="text-xs text-destructive">{emailCheck.error}</p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="phone">电话</Label>
          <Input
            id="phone"
            name="phone"
            value={form.phone}
            onChange={(e) => update('phone', e.target.value)}
            placeholder="带国家区号，如 +1 212 555 0123"
          />
          {!customer && form.phone.trim() && phoneCheck.error && (
            <p className="text-xs text-destructive">{phoneCheck.error}</p>
          )}
          {!customer && form.phone.trim() && !phoneCheck.error && phoneCheck.warning && (
            <p className="text-xs text-amber-700">{phoneCheck.warning}</p>
          )}
        </div>
      </div>

      {!customer && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs leading-relaxed text-amber-950">
          <p>
            新建客户须至少填写<strong>真实邮箱</strong>或<strong>真实电话</strong>其中一项（两者都有更好）；电话会尽量按国家/地区规范为带国际区号的格式，占位、规律、示例或临时邮箱/电话将被拦截。电话与所选国家/地区不一致时仅作提示，仍可新建客户。
          </p>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="address">地址</Label>
        <Textarea
          id="address"
          name="address"
          rows={2}
          value={form.address}
          onChange={(e) => update('address', e.target.value)}
          onBlur={handleAddressBlur}
        />
      </div>

      {/* City / State / Postal Code row */}
      <div className="grid grid-cols-3 gap-3">
        <div className="relative space-y-2" ref={cityRef}>
          <Label htmlFor="city" className="flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" />
            城市
          </Label>
          <Input
            id="city"
            name="city"
            value={form.city}
            onChange={(e) => handleCityChange(e.target.value)}
            onFocus={() => { if (cityResults.length) setShowCitySuggestions(true) }}
            placeholder="输入城市自动匹配邮编"
            autoComplete="off"
          />
          {showCitySuggestions && cityResults.length > 0 && (
            <div className="absolute top-full left-0 z-50 mt-1 w-full max-h-48 overflow-y-auto rounded-md border bg-popover shadow-md">
              {cityResults.map((r, i) => (
                <button
                  key={`${r.postal_code}-${i}`}
                  type="button"
                  className="w-full px-3 py-2 text-left text-sm hover:bg-accent flex justify-between"
                  onClick={() => selectCitySuggestion(r)}
                >
                  <span>{r.place_name}</span>
                  <span className="text-muted-foreground">{r.postal_code}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="state">州/省</Label>
          <Input
            id="state"
            name="state"
            value={form.state}
            onChange={(e) => update('state', e.target.value)}
          />
        </div>

        <div className="relative space-y-2" ref={postalRef}>
          <Label htmlFor="postal_code" className="flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" />
            邮编
          </Label>
          <Input
            id="postal_code"
            name="postal_code"
            value={form.postal_code}
            onChange={(e) => handlePostalChange(e.target.value)}
            onFocus={() => { if (postalResults.length) setShowPostalSuggestions(true) }}
            placeholder="输入邮编自动匹配城市"
            autoComplete="off"
          />
          {showPostalSuggestions && postalResults.length > 0 && (
            <div className="absolute top-full left-0 z-50 mt-1 w-full max-h-48 overflow-y-auto rounded-md border bg-popover shadow-md">
              {postalResults.map((r, i) => (
                <button
                  key={`${r.postal_code}-${i}`}
                  type="button"
                  className="w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => selectPostalSuggestion(r)}
                >
                  <span className="font-medium">{r.postal_code}</span>
                  <span className="ml-2 text-muted-foreground">
                    {r.place_name}{r.state_name ? `, ${r.state_name}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label>分组</Label>
        <Select value={groupId} onValueChange={setGroupId}>
          <SelectTrigger>
            <SelectValue placeholder="选择分组" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_GROUP}>未分组</SelectItem>
            {groups.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor={acquisitionFieldId}>获客渠道{!customer && ' *'}</Label>
        <select
          id={acquisitionFieldId}
          value={acquisitionShopId}
          required={!customer}
          disabled={pending || acquisitionShops.status !== 'ready' || (!customer && acquisitionShopsUnavailable)}
          aria-describedby={`${acquisitionFieldId}-status`}
          onChange={(event) => setAcquisitionShopId(event.target.value)}
          className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value="" disabled={!customer}>{customer ? '未选择' : '请选择获客渠道'}</option>
          {savedShopId && !savedShop?.is_active && (
            <option value={savedShopId} disabled>
              {savedShop ? `${savedShop.name}（已停用）` : '原获客渠道'}
            </option>
          )}
          {Array.from(shopGroups, ([groupId, group]) => (
            <optgroup key={groupId ?? NO_GROUP} label={group.label}>
              {group.shops.map((shop) => (
                <option key={shop.id} value={shop.id}>{shop.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <div id={`${acquisitionFieldId}-status`} className="flex items-center gap-2 text-xs text-muted-foreground">
          <span role="status">
            {acquisitionShops.status === 'loading' ? '正在读取店铺…'
              : acquisitionShops.status === 'error'
                ? (customer ? '店铺读取失败，可重试或继续保存其他信息。' : '店铺读取失败，请重试后选择获客渠道。')
                : shopGroups.size === 0
                  ? (customer ? '暂无启用的店铺。' : '暂无启用的店铺，请先在店铺设置中启用店铺。')
                  : (customer ? '选填，店铺按店铺分组显示。' : '必选，店铺按店铺分组显示。')}
          </span>
          {acquisitionShops.status === 'error' && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto px-0 py-0"
              disabled={pending}
              onClick={() => {
                setAcquisitionShops({ status: 'loading' })
                setShopLoadAttempt((attempt) => attempt + 1)
              }}
            >
              重试
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="remarks">备注</Label>
        <Textarea
          id="remarks"
          name="remarks"
          rows={3}
          value={form.remarks}
          onChange={(e) => update('remarks', e.target.value)}
          placeholder="客户相关备注，例如偏好、历史情况等"
        />
      </div>

      {!customer && (duplicateMatches.length > 0 || duplicateChecking) && (
        <div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <div className="flex items-center gap-2 font-medium">
            <span>查重提醒</span>
            {duplicateChecking && <span className="text-xs font-normal">正在查重…</span>}
          </div>
          {duplicateMatches.length > 0 && (
            <>
              <div className="space-y-2">
                {duplicateMatches.map((match) => (
                  <div key={match.id} className="rounded-md border border-amber-200 bg-white/70 p-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{match.name}</span>
                      {duplicateMatchLabels(match.match_types).map((label) => (
                        <span
                          key={label}
                          className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900"
                        >
                          {label}
                        </span>
                      ))}
                      <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                        {match.pool_status === 'public' ? '公海客户' : '私海客户'}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      {match.company && <span>{match.company}</span>}
                      {match.country && <span>{match.country}</span>}
                      {match.owner_name && <span>归属：{match.owner_name}</span>}
                      {match.email && <span>{match.email}</span>}
                      {match.phone && <span>{match.phone}</span>}
                    </div>
                  </div>
                ))}
              </div>
              {needsDuplicateApproval ? (
                <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4"
                    checked={allowDuplicateSubmit}
                    onChange={(event) => setAllowDuplicateSubmit(event.target.checked)}
                  />
                  <span>我已核对上方匹配结果，仍要申请新建客户并提交管理员审批。</span>
                </label>
              ) : (
                <p className="text-xs">当前只有名称提示，仅供人工核对，不触发审批，可直接保存。</p>
              )}
            </>
          )}
        </div>
      )}

      <Button type="submit" disabled={pending || uploading || (!customer && acquisitionShopsUnavailable)} className="w-full">
        {pending
          ? '保存中…'
          : uploading
            ? '上传中…'
            : !customer && needsDuplicateApproval && allowDuplicateSubmit
              ? '确认并提交管理员审批'
              : '保存'}
      </Button>
    </form>
  )
}
