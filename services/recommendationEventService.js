// services/recommendationEventService.js

const RecommendationEvent = require('../models/RecommendationEvent');

class RecommendationEventService {
  static async log(event) {
    try {
      if (!event?.userId || !event?.articleId || !event?.eventType) return;
      await RecommendationEvent.create({
        recommendationModel: 'behavior_log',
        source: 'unknown',
        ...event
      });
    } catch (error) {
      console.warn('Recommendation event logging skipped:', error.message);
    }
  }

  static async logMany(events) {
    try {
      const validEvents = (events || []).filter(event =>
        event?.userId && event?.articleId && event?.eventType
      );
      if (!validEvents.length) return;
      await RecommendationEvent.insertMany(
        validEvents.map(event => ({
          recommendationModel: 'behavior_log',
          source: 'unknown',
          ...event
        })),
        { ordered: false }
      );
    } catch (error) {
      console.warn('Recommendation event batch logging skipped:', error.message);
    }
  }
}

module.exports = RecommendationEventService;
