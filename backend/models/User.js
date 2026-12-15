const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  },
  password: {
    type: String,
    default: null,
  },
  googleId: {
    type: String,
    default: null,
  },
  avatar: {
    type: String,
    default: null,
  },
  role: {
    type: String,
    enum: ['student', 'editor', 'admin'],
    default: 'student',
  },
  permissions: {
    type: [String],
    default: [],
  },
  roleChangedAt: {
    type: Date,
    default: null,
  },
  roleChangedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'banned'],
    default: 'pending',
  },
  banReason: {
    type: String,
    default: '',
  },
  statusBeforeBan: { type: String, enum: ['pending', 'approved', 'rejected'], default: null },
  isProfileComplete: {
    type: Boolean,
    default: false,
  },
  university: {
    type: String,
    default: '',
    trim: true,
  },
  studentId: {
    type: String,
    default: '',
    trim: true,
  },
  degreeProgram: {
    type: String,
    default: 'B.Sc. Undergraduate Thesis',
  },
  researchDomain: {
    type: String,
    default: 'Computer Science & NLP',
  },
  thesisGoal: {
    type: String,
    default: '',
  },
  idCardProof: {
    type: String,
    default: '',
  },
  verifiedAt: {
    type: Date,
    default: null,
  },
  verifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  provisionedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },

  savedPapers: [{
    paperId: { type: String, required: true },
    title: { type: String, required: true },
    abstract: { type: String, default: '', maxlength: 12000 },
    doi: { type: String, default: '' },
    authors: { type: String, default: '' },
    year: { type: Number, default: null },
    pdfUrl: { type: String, default: '' },
    publicationType: { type: String, default: 'unknown' },
    degreeType: { type: String, default: '' },
    venue: { type: String, default: '' },
    publisher: { type: String, default: '' },
    notes: { type: String, default: '' },
    readingStatus: {
      type: String,
      enum: ['To read', 'Reading', 'Reviewed', 'To cite'],
      default: 'To read',
    },
    structuredNotes: {
      researchQuestion: { type: String, default: '' },
      method: { type: String, default: '' },
      dataset: { type: String, default: '' },
      findings: { type: String, default: '' },
      limitations: { type: String, default: '' },
      relevanceToMyThesis: { type: String, default: '' },
    },
    savedAt: { type: Date, default: Date.now },
  }],

  researchPlan: {
    select: false,
    type: new mongoose.Schema({
      title: { type: String, maxlength: 180, default: '' },
      goal: { type: String, maxlength: 1200, default: '' },
      targetDate: { type: String, default: '' },
      tasks: { type: [new mongoose.Schema({ id: String, title: { type: String, maxlength: 120 }, done: Boolean }, { _id: false })], default: () => require('../services/researchPlan').initialPlan().tasks },
      version: { type: Number, default: 0 },
      updatedAt: { type: Date, default: null },
    }, { _id: false }),
    default: () => ({}),
  },

  collections: [{
    shareToken: { type: String },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    paperIds: [{ type: String }],
    createdAt: { type: Date, default: Date.now },
  }],

  searchHistory: [{
    query: { type: String, required: true },
    searchedAt: { type: Date, default: Date.now },
  }],

  dailySearchUsage: {
    date: { type: String, default: '' },
    count: { type: Number, default: 0 },
  },

  dailyDatasetUsage: {
    date: { type: String, default: '' },
    count: { type: Number, default: 0 },
  },

  dailySummaryUsage: {
    date: { type: String, default: '' },
    count: { type: Number, default: 0 },
  },

  topicAlerts: [{
    topic: { type: String, required: true },
    venueId: { type: String, default: '' },
    category: { type: String, default: 'All Disciplines' },
    active: { type: Boolean, default: true },
    lastCheckedAt: { type: Date, default: null },
    externalCheckedAt: { type: Date, default: null },
    externalCheckedId: { type: String, default: '' },
    publicationType: { type: String, enum: ['', 'thesis'], default: '' },
    onlineCheckedAt: { type: Date, default: null },
    onlineCheckStatus: { type: String, enum: ['ok', 'limited', 'unavailable', 'disabled'], default: 'ok' },
    createdAt: { type: Date, default: Date.now },
  }],

  comparisons: [{
    title: { type: String, required: true },
    paperIds: [{ type: String }],
    criteria: {
      type: Map,
      of: new mongoose.Schema({
        researchQuestion: { type: String, default: '' },
        methodology: { type: String, default: '' },
        dataset: { type: String, default: '' },
        findings: { type: String, default: '' },
        limitations: { type: String, default: '' },
      }, { _id: false }),
    },
    updatedAt: { type: Date, default: Date.now },
  }],

  createdAt: {
    type: Date,
    default: Date.now,
  },
});

userSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      googleId: { $type: 'string' },
    },
  }
);

module.exports = mongoose.model('User', userSchema);
