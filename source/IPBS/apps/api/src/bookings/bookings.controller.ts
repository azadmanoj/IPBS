import { assertPassengerAccess, seesAllBookings } from '../common/pii';
import { BadRequestException, NotFoundException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { BookingsService } from './bookings.service';
import { CancelBookingDto, CreateBookingDto, MyBookingsQuery, QuoteDto, VerifyTicketQuery } from './dto/bookings.dto';
import { TicketService } from './ticket.service';

@ApiTags('Bookings')
@ApiBearerAuth()
@Controller({ path: 'bookings', version: '1' })
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly tickets: TicketService,
  ) {}

  @Post('quote')
  quote(@CurrentUser() user: AuthUser, @Body() dto: QuoteDto) {
    return this.bookings.quote(dto, user.id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBookingDto) {
    return this.bookings.create(user, dto);
  }

  @Get('my')
  mine(@CurrentUser() user: AuthUser, @Query() q: MyBookingsQuery) {
    return this.bookings.listMine(user.id, q.tab);
  }

  @Public()
  @Get('verify')
  verify(@Query() q: VerifyTicketQuery) {
    return this.bookings.verifyTicket(q.pnr, q.sig);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.bookings.getDetail(id, user);
  }

  @Post(':id/cancel')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Body() dto: CancelBookingDto) {
    return this.bookings.cancelByCustomer(id, user, dto.reason);
  }

  @Get(':id/ticket')
  async ticket(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const booking = await this.bookings.loadAuthorized(id, user);
    if (booking.userId !== user.id) {
      // Staff downloading a customer's ticket see every passenger detail: same rules as the booking detail.
      assertPassengerAccess(user);
      if (!seesAllBookings(user) && booking.agentUserId !== user.id) throw new NotFoundException('Booking not found');
    }
    if (!['CONFIRMED', 'COMPLETED', 'CANCELLATION_REQUESTED'].includes(booking.status)) {
      throw new BadRequestException('Ticket is available only for confirmed bookings.');
    }
    const pdf = await this.tickets.render(booking);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="IPBS-${booking.pnr}.pdf"` });
    return new StreamableFile(pdf);
  }
}
