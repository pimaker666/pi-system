'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import Image from 'next/image'
import { z } from 'zod'
import { productSchema, type ProductInput, CURRENCIES } from '@/schemas/product'
import { createProduct, updateProduct } from '@/lib/actions/products'
import { useImageUpload } from '@/lib/hooks/use-image-upload'
import { useFileDrop, useFilePaste, validateImageFile } from '@/lib/hooks/use-file-drop'
import { toImageSrc } from '@/lib/supabase/image'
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
import { cn } from '@/lib/utils'
import { readLastProductGroupId, rememberProductGroupId } from '@/lib/last-product-group'
import type { Product, ProductGroup } from '@/types'

const NO_GROUP = '__none__'

// 新增产品必选分组；编辑旧产品仍保留 productSchema，兼容历史未分组数据。
const createProductFormSchema = productSchema.superRefine((values, ctx) => {
  if (!values.group_id) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['group_id'],
      message: '请选择产品品类',
    })
  }
})

export function ProductForm({
  product,
  groups = [],
  returnHref = '/products',
}: {
  product?: Product
  groups?: ProductGroup[]
  returnHref?: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [imageUrl, setImageUrl] = useState(product?.image_url ?? '')
  const { upload, uploading } = useImageUpload({ bucket: 'product-images' })
  // 新增产品默认带出上一次新增/编辑时选过的品类；编辑则沿用该产品当前品类。
  const [initialGroupId] = useState(() => {
    if (product) return product.group_id ?? ''
    const remembered = readLastProductGroupId()
    return remembered && groups.some((group) => group.id === remembered) ? remembered : ''
  })

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<ProductInput>({
    resolver: zodResolver(product ? productSchema : createProductFormSchema),
    defaultValues: {
      name: product?.name ?? '',
      description: product?.description ?? '',
      specification: product?.specification ?? '',
      weight_g: product?.weight_g ?? undefined,
      unit: product?.unit ?? 'pcs',
      unit_price: product?.unit_price ?? 0,
      currency: product?.currency ?? 'USD',
      image_url: product?.image_url ?? '',
      category: product?.category ?? '',
      group_id: initialGroupId,
      is_active: product?.is_active ?? true,
    },
  })

  const currency = watch('currency')
  const groupId = watch('group_id')
  const isActive = watch('is_active')

  async function handleImage(file: File) {
    const invalidReason = validateImageFile(file)
    if (invalidReason) {
      toast.error(invalidReason)
      return
    }
    try {
      const url = await upload(file)
      setImageUrl(url)
      setValue('image_url', url)
      toast.success('图片已上传')
    } catch {
      toast.error('图片上传失败')
    }
  }

  function handleImageChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void handleImage(file)
  }

  const { dragging: imageDragging, dropProps: imageDropProps } = useFileDrop({
    onFile: (file) => handleImage(file),
    disabled: uploading,
  })
  const { pasteRef: imagePasteRef } = useFilePaste({
    onFiles: (files) => {
      const file = files[0]
      if (file) void handleImage(file)
    },
    disabled: uploading,
  })

  function onSubmit(values: ProductInput) {
    const fd = new FormData()
    Object.entries(values).forEach(([k, v]) => fd.append(k, String(v ?? '')))
    startTransition(async () => {
      const result = product
        ? await updateProduct(product.id, fd)
        : await createProduct(fd)
      if (result.ok) {
        // 新增时记住所选品类；编辑时只有真的改了品类才更新默认值。
        if (!product || values.group_id !== (product.group_id ?? '')) {
          rememberProductGroupId(values.group_id)
        }
        toast.success(product ? '产品已更新' : '产品已创建')
        router.push(returnHref)
        router.refresh()
      } else {
        toast.error(result.error ?? '保存失败')
      }
    })
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="max-w-2xl space-y-6">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="name">产品名称</Label>
          <Input id="name" {...register('name')} />
          {errors.name && <p className="text-sm text-destructive">{errors.name.message}</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="unit">单位</Label>
          <Input id="unit" {...register('unit')} />
          {errors.unit && <p className="text-sm text-destructive">{errors.unit.message}</p>}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="description">描述</Label>
        <Textarea id="description" rows={3} {...register('description')} />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="specification">SPECIFICATION（规格）</Label>
          <Input id="specification" placeholder="例如：50ml / 24pcs per box" {...register('specification')} />
          {errors.specification && (
            <p className="text-sm text-destructive">{errors.specification.message}</p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="weight_g">克重（g）</Label>
          <Input
            id="weight_g"
            type="number"
            step="0.001"
            min={0}
            placeholder="例如：500（留空表示未填）"
            {...register('weight_g')}
          />
          {errors.weight_g && (
            <p className="text-sm text-destructive">{errors.weight_g.message}</p>
          )}
          <p className="text-xs text-muted-foreground">默认不出现在 PI 中，仅用于计算重量。</p>
        </div>
      </div>

      <div className="space-y-2">
        <Label>
          品类
          {!product && <span className="ml-0.5 text-destructive">*</span>}
        </Label>
        <Select
          value={groupId || (product ? NO_GROUP : '')}
          onValueChange={(v) => setValue('group_id', v === NO_GROUP ? '' : v, { shouldValidate: true })}
        >
          <SelectTrigger aria-invalid={Boolean(errors.group_id)}>
            <SelectValue placeholder="请选择品类" />
          </SelectTrigger>
          <SelectContent>
            {product && <SelectItem value={NO_GROUP}>未分类</SelectItem>}
            {groups.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.group_id && (
          <p className="text-sm text-destructive">{errors.group_id.message}</p>
        )}
        {!product && groups.length === 0 && (
          <p className="text-sm text-muted-foreground">
            暂无产品品类，请先到「产品品类」中创建。
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="unit_price">单价</Label>
          <Input id="unit_price" type="number" step="0.0001" {...register('unit_price')} />
          {errors.unit_price && (
            <p className="text-sm text-destructive">{errors.unit_price.message}</p>
          )}
        </div>
        <div className="space-y-2">
          <Label>币种</Label>
          <Select value={currency} onValueChange={(v) => setValue('currency', v as ProductInput['currency'])}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CURRENCIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="image">产品图片</Label>
        <div
          ref={imagePasteRef}
          className={cn(
            'rounded-md border border-dashed p-3 transition-colors',
            imageDragging ? 'border-primary bg-primary/5' : 'border-input',
          )}
          {...imageDropProps}
        >
          <Input id="image" type="file" accept="image/*" onChange={handleImageChange} disabled={uploading} />
          <p className="mt-1 text-xs text-muted-foreground">支持拖放、粘贴或选择 JPG/PNG/WebP 图片，最大 20MB。</p>
        </div>
        {uploading && <p className="text-sm text-muted-foreground">上传中…</p>}
        {imageUrl && (
          <div className="relative mt-2 h-32 w-32 overflow-hidden rounded-md border">
            <Image src={toImageSrc(imageUrl)} alt="预览" fill className="object-cover" sizes="128px" />
          </div>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={isActive}
          onChange={(e) => setValue('is_active', e.target.checked)}
          className="h-4 w-4"
        />
        上架（可用于开 PI）
      </label>

      <div className="flex gap-3">
        <Button type="submit" disabled={pending || uploading}>
          {pending ? '保存中…' : '保存'}
        </Button>
        <Button type="button" variant="outline" onClick={() => router.push(returnHref)}>
          取消
        </Button>
      </div>
    </form>
  )
}
