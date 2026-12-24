import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { UPLOAD_HARD_CEILING_BYTES } from '../common/uploads/upload-policy';
import { ExpenseReceiptsService, UploadedReceipt } from './expense-receipts.service';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { CategoryQuery, CreateCategoryDto, CreateExpenseDto, ExpenseQuery, RejectExpenseDto, UpdateCategoryDto, UpdateExpenseDto } from './dto/expenses.dto';
import { ExpenseCategoriesService, ExpensesService } from './expenses.service';

@ApiTags('Admin – Finance – Expense categories')
@ApiBearerAuth()
@Controller({ path: 'admin/finance/expense-categories', version: '1' })
export class ExpenseCategoriesController {
  constructor(private readonly categories: ExpenseCategoriesService) {}

  @Get()
  @RequirePermissions('finance.view')
  list(@CurrentUser() u: AuthUser, @Query() q: CategoryQuery) {
    return this.categories.list(u, q);
  }

  @Post()
  @RequirePermissions('finance.settings')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateCategoryDto) {
    return this.categories.create(u, dto);
  }

  @Patch(':id')
  @RequirePermissions('finance.settings')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto) {
    return this.categories.update(u, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('finance.settings')
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.categories.remove(u, id);
  }
}

@ApiTags('Admin – Finance – Expenses')
@ApiBearerAuth()
@Controller({ path: 'admin/finance/expenses', version: '1' })
export class ExpensesController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly receipts: ExpenseReceiptsService,
  ) {}

  @Get(':id/receipts')
  @RequirePermissions('finance.view')
  listReceipts(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.receipts.list(u, id);
  }

  /** Multer only enforces the fixed server ceiling; the configured limit and allowed types are applied by the central upload policy. */
  @Post(':id/receipts')
  @RequirePermissions('expenses.create')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_HARD_CEILING_BYTES, files: 1 } }))
  uploadReceipt(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: UploadedReceipt | undefined) {
    return this.receipts.upload(u, id, file);
  }

  @Delete(':id/receipts/:receiptId')
  @RequirePermissions('expenses.create')
  removeReceipt(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('receiptId', ParseUUIDPipe) receiptId: string) {
    return this.receipts.remove(u, id, receiptId);
  }

  /** Authenticated, owner-isolated download; receipts are never served statically. */
  @Get(':id/receipts/:receiptId/download')
  @RequirePermissions('finance.view')
  async downloadReceipt(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('receiptId', ParseUUIDPipe) receiptId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.receipts.open(u, id, receiptId);
    res.set({ 'Content-Type': f.mime, 'Content-Disposition': `attachment; filename="${f.fileName.replace(/"/g, '')}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return new StreamableFile(f.stream);
  }

  @Get()
  @RequirePermissions('finance.view')
  list(@CurrentUser() u: AuthUser, @Query() q: ExpenseQuery) {
    return this.expenses.list(u, q);
  }

  @Get(':id')
  @RequirePermissions('finance.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.get(u, id);
  }

  @Post()
  @RequirePermissions('expenses.create')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateExpenseDto) {
    return this.expenses.create(u, dto);
  }

  @Patch(':id')
  @RequirePermissions('expenses.create')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateExpenseDto) {
    return this.expenses.update(u, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('expenses.create')
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.remove(u, id);
  }

  @Post(':id/submit')
  @RequirePermissions('expenses.create')
  submit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.submit(u, id);
  }

  @Post(':id/approve')
  @RequirePermissions('expenses.approve')
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.approve(u, id);
  }

  @Post(':id/reject')
  @RequirePermissions('expenses.approve')
  reject(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectExpenseDto) {
    return this.expenses.reject(u, id, dto.reason);
  }
}
