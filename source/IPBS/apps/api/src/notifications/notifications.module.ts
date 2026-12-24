import { Global, Module } from '@nestjs/common';
import { BoardingReminderService } from './boarding-reminder.service';
import { ContactController } from './contact.controller';
import { NotificationListeners } from './notification.listeners';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Global()
@Module({
  controllers: [NotificationsController, ContactController],
  providers: [NotificationsService, NotificationListeners, BoardingReminderService],
  exports: [NotificationsService, BoardingReminderService],
})
export class NotificationsModule {}
