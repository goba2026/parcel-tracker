// Synthetic courier answers shaped like the real APIs. Numbers and places are made up.

export const DHL_NUMBER = '1234567890';

export const dhlInTransit = {
  shipments: [
    {
      id: DHL_NUMBER,
      service: 'express',
      status: {
        timestamp: '2026-11-20T09:15:00',
        location: { address: { addressLocality: 'Leipzig', countryCode: 'DE' } },
        statusCode: 'transit',
        status: 'TRANSIT',
        description: 'Shipment has departed from a DHL facility in Leipzig',
        remark: '',
        nextSteps: 'Delivery is planned for later this week.',
      },
      estimatedTimeOfDelivery: '2026-11-24T12:00:00Z',
      events: [
        {
          timestamp: '2026-11-18T14:30:00',
          location: { address: { addressLocality: 'Hong Kong', countryCode: 'HK' } },
          statusCode: 'pre-transit',
          status: 'PRE-TRANSIT',
          description: 'Shipment picked up',
        },
        {
          timestamp: '2026-11-20T09:15:00',
          location: { address: { addressLocality: 'Leipzig', countryCode: 'DE' } },
          statusCode: 'transit',
          status: 'TRANSIT',
          description: 'Shipment has departed from a DHL facility in Leipzig',
        },
        {
          timestamp: '2026-11-19T20:00:00',
          location: { address: { addressLocality: 'Hong Kong', countryCode: 'HK' } },
          statusCode: 'transit',
          status: 'TRANSIT',
          description: 'Processed at DHL Hub',
        },
      ],
    },
  ],
};

export const dhlOutForDelivery = {
  shipments: [
    {
      status: {
        timestamp: '2026-11-24T07:40:00',
        location: { address: { addressLocality: 'Portland', countryCode: 'US' } },
        statusCode: 'transit',
        status: 'TRANSIT',
        description: 'With delivery courier',
      },
      events: [],
    },
  ],
};

export const dhlDelivered = {
  shipments: [
    {
      status: {
        timestamp: '2026-11-24T13:02:00',
        statusCode: 'delivered',
        status: 'DELIVERED',
        description: 'Delivered, signed by J SMITH',
      },
      events: [
        { timestamp: '2026-11-24T13:02:00', statusCode: 'delivered', description: 'Delivered, signed by J SMITH' },
        { timestamp: '2026-11-24T07:40:00', statusCode: 'transit', description: 'With delivery courier' },
      ],
    },
  ],
};

export const dhlFailure = {
  shipments: [
    {
      status: {
        timestamp: '2026-11-24T15:00:00',
        statusCode: 'failure',
        status: 'FAILURE',
        description: 'Delivery attempted, recipient not available',
        remark: 'A notice card was left.',
      },
      events: [],
    },
  ],
};

/** Ship24 multi-event result: customs duty due on the way. Newest event is listed LAST on purpose. */
export const ship24Customs = {
  data: {
    trackings: [
      {
        tracker: { trackerId: 'fake-tracker', trackingNumber: '9400100000000000000000' },
        shipment: {
          shipmentId: 'fake-shipment',
          statusCode: 'transit',
          statusCategory: 'in_transit',
          statusMilestone: 'in_transit',
          originCountryCode: 'CN',
          destinationCountryCode: 'GB',
          delivery: {
            estimatedDeliveryDate: '2026-12-09T00:00:00.000Z',
            courierEstimatedDeliveryDate: null,
            service: null,
            signedBy: null,
          },
        },
        events: [
          {
            eventId: 'e1',
            trackingNumber: '9400100000000000000000',
            status: 'Shipment information received',
            occurrenceDatetime: '2026-11-25T08:00:00',
            location: 'Shenzhen, CN',
            statusCode: 'info',
            statusCategory: 'pending',
            statusMilestone: 'info_received',
            courierCode: 'cn-post',
          },
          {
            eventId: 'e2',
            trackingNumber: '9400100000000000000000',
            status: 'Departed from origin airport',
            occurrenceDatetime: '2026-11-28T03:20:00+08:00',
            location: 'Hong Kong',
            statusCode: 'transit',
            statusCategory: 'in_transit',
            statusMilestone: 'in_transit',
            courierCode: 'cn-post',
          },
          {
            eventId: 'e4',
            trackingNumber: '9400100000000000000000',
            status: 'Import duties and taxes due before delivery - pay online',
            occurrenceDatetime: '2026-12-02T10:45:00Z',
            location: 'London, GB',
            statusCode: 'transit',
            statusCategory: 'in_transit',
            statusMilestone: 'in_transit',
            courierCode: 'royal-mail',
          },
          {
            eventId: 'e3',
            trackingNumber: '9400100000000000000000',
            status: 'Arrived at destination country',
            occurrenceDatetime: '2026-12-01T22:10:00Z',
            location: 'London, GB',
            statusCode: 'transit',
            statusCategory: 'in_transit',
            statusMilestone: 'in_transit',
            courierCode: 'royal-mail',
          },
        ],
        statistics: { timestamps: {} },
      },
    ],
  },
};

export const ship24Delivered = {
  data: {
    trackings: [
      {
        shipment: {
          statusMilestone: 'delivered',
          delivery: { estimatedDeliveryDate: null, courierEstimatedDeliveryDate: null, signedBy: 'J SMITH' },
        },
        events: [
          {
            eventId: 'd2',
            status: 'Delivered, signed by J SMITH',
            occurrenceDatetime: '2026-12-03T14:00:00Z',
            location: 'Bristol, GB',
            statusMilestone: 'delivered',
          },
          {
            eventId: 'd1',
            status: 'Out for delivery',
            occurrenceDatetime: '2026-12-03T07:00:00Z',
            location: 'Bristol, GB',
            statusMilestone: 'out_for_delivery',
          },
        ],
      },
    ],
  },
};

export const ship24NoData = {
  data: {
    trackings: [
      {
        tracker: { trackerId: 'fake-tracker', trackingNumber: 'ZZ123456789ZZ' },
        shipment: {
          shipmentId: 'fake-shipment',
          statusCode: null,
          statusCategory: null,
          statusMilestone: null,
          originCountryCode: null,
          destinationCountryCode: null,
          delivery: { estimatedDeliveryDate: null, courierEstimatedDeliveryDate: null, signedBy: null },
        },
        events: [],
      },
    ],
  },
};

export const ship24Returned = {
  data: {
    trackings: [
      {
        shipment: { statusMilestone: 'exception', delivery: {} },
        events: [
          {
            status: 'Returned to sender',
            occurrenceDatetime: '2026-12-05T09:00:00Z',
            location: 'Leeds, GB',
            statusMilestone: 'exception',
          },
        ],
      },
    ],
  },
};
