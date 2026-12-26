const mongoose = require('mongoose');

const timezoneSchema = new mongoose.Schema({
  zoneName: {
    type: String,
    required: true
  },
  gmtOffset: {
    type: Number,
    required: true
  },
  gmtOffsetName: {
    type: String,
    required: true
  },
  abbreviation: {
    type: String,
    required: true
  },
  tzName: {
    type: String,
    required: true
  }
}, { _id: false });

const translationsSchema = new mongoose.Schema({
  kr: String,
  'pt-BR': String,
  pt: String,
  nl: String,
  hr: String,
  fa: String,
  de: String,
  es: String,
  fr: String,
  ja: String,
  it: String,
  cn: String,
  tr: String
}, { _id: false });

const countrySchema = new mongoose.Schema({
  id: {
    type: Number,
    required: true,
    unique: true
  },
  name: {
    type: String,
    required: true
  },
  iso3: {
    type: String,
    required: true,
    maxlength: 3
  },
  iso2: {
    type: String,
    required: true,
    maxlength: 2
  },
  numeric_code: {
    type: String,
    required: true
  },
  phone_code: {
    type: String,
    required: true
  },
  capital: {
    type: String,
    required: true
  },
  currency: {
    type: String,
    required: true
  },
  currency_name: {
    type: String,
    required: true
  },
  currency_symbol: {
    type: String,
    required: true
  },
  tld: {
    type: String,
    required: true
  },
  native: {
    type: String,
    required: true
  },
  region: {
    type: String,
    required: true
  },
  subregion: {
    type: String,
    required: true
  },
  timezones: [timezoneSchema],
  translations: translationsSchema,
  latitude: {
    type: String,
    required: true
  },
  longitude: {
    type: String,
    required: true
  },
  emoji: {
    type: String,
    required: true
  },
  emojiU: {
    type: String,
    required: true
  }
}, {
  timestamps: true,
  collection: 'countries'
});

// Indexes for better performance
countrySchema.index({ name: 1 });
countrySchema.index({ iso2: 1 });
countrySchema.index({ iso3: 1 });
countrySchema.index({ 'timezones.zoneName': 1 });
countrySchema.index({ 'timezones.gmtOffset': 1 });

// Static method to get all unique timezones
countrySchema.statics.getAllTimezones = function() {
  return this.aggregate([
    { $unwind: '$timezones' },
    { 
      $group: { 
        _id: {
          zoneName: '$timezones.zoneName',
          gmtOffset: '$timezones.gmtOffset'
        },
        zoneName: { $first: '$timezones.zoneName' },
        gmtOffset: { $first: '$timezones.gmtOffset' },
        gmtOffsetName: { $first: '$timezones.gmtOffsetName' },
        abbreviation: { $first: '$timezones.abbreviation' },
        tzName: { $first: '$timezones.tzName' },
        // Get the first country for this timezone
        country: { $first: '$name' },
        emoji: { $first: '$emoji' },
        iso2: { $first: '$iso2' },
        iso3: { $first: '$iso3' },
        region: { $first: '$region' },
        subregion: { $first: '$subregion' },
        // Collect all countries that use this timezone
        countries: { 
          $push: {
            name: '$name',
            emoji: '$emoji',
            iso2: '$iso2'
          }
        }
      }
    },
    { $sort: { 'gmtOffset': 1, 'zoneName': 1 } },
    {
      $project: {
        _id: '$_id.zoneName',
        zoneName: '$zoneName',
        gmtOffset: '$gmtOffset',
        gmtOffsetName: '$gmtOffsetName',
        abbreviation: '$abbreviation',
        tzName: '$tzName',
        country: '$country',
        emoji: '$emoji',
        iso2: '$iso2',
        iso3: '$iso3',
        region: '$region',
        subregion: '$subregion',
        countries: '$countries',
        // Improved display format with unique identifier
        displayName: {
          $concat: [
            '$country', 
            ' (', 
            '$gmtOffsetName', 
            ') - ', 
            '$zoneName',
            ' ',
            '$emoji'
          ]
        },
        shortDisplay: {
          $concat: ['$emoji', ' ', '$gmtOffsetName', ' - ', '$country']
        },
        longDisplay: {
          $concat: [
            '$emoji', 
            ' ', 
            '$zoneName', 
            ' (', 
            '$gmtOffsetName', 
            ') - ', 
            '$country'
          ]
        }
      }
    }
  ]);
};

module.exports = mongoose.model('countries', countrySchema);