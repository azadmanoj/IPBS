import { Global, Module } from '@nestjs/common';
import { ConsoleEmailProvider, ConsoleSmsProvider, MockWhatsAppProvider } from './adapters/console-messaging.providers';
import { MockPaymentGateway } from './adapters/mock-payment.gateway';
import { InternalInvoiceProvider, MockAccountingProvider, MockAnalyticsProvider, MockGpsProvider, MockMapsProvider } from './adapters/mock-platform.providers';
import { RazorpayPaymentGateway } from './adapters/razorpay-payment.gateway';
import { AnalyticsService } from './analytics.service';
import { BookingContextService } from './booking-context.service';
import { AccountingController, GpsController, InvoiceController } from './integration-endpoints.controller';
import { IntegrationEndpointsService } from './integration-endpoints.service';
import { INTEGRATION_ADAPTERS, IntegrationRegistry } from './integration.registry';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsAdminService } from './integrations-admin.service';
import { IntegrationsBootstrap } from './integrations.bootstrap';
import { NotificationTemplatesController } from './templates/notification-templates.controller';
import { NotificationTemplatesService } from './templates/notification-templates.service';
import { TemplateRenderer } from './templates/template.renderer';
import { TemplateResolver } from './templates/template.resolver';

const ADAPTER_CLASSES = [
  MockPaymentGateway,
  RazorpayPaymentGateway,
  ConsoleSmsProvider,
  ConsoleEmailProvider,
  MockWhatsAppProvider,
  MockMapsProvider,
  MockGpsProvider,
  MockAccountingProvider,
  InternalInvoiceProvider,
  MockAnalyticsProvider,
];

/** Integration adapters (payment, SMS, e-mail, WhatsApp, maps, GPS, accounting, invoice, analytics) + notification templates. */
@Global()
@Module({
  controllers: [IntegrationsController, GpsController, AccountingController, InvoiceController, NotificationTemplatesController],
  providers: [
    ...ADAPTER_CLASSES,
    { provide: INTEGRATION_ADAPTERS, useFactory: (...adapters: unknown[]) => adapters, inject: ADAPTER_CLASSES },
    IntegrationRegistry,
    IntegrationsBootstrap,
    IntegrationsAdminService,
    IntegrationEndpointsService,
    BookingContextService,
    AnalyticsService,
    TemplateRenderer,
    TemplateResolver,
    NotificationTemplatesService,
  ],
  exports: [...ADAPTER_CLASSES, IntegrationRegistry, IntegrationsBootstrap, BookingContextService, AnalyticsService, TemplateRenderer, TemplateResolver],
})
export class IntegrationsModule {}
