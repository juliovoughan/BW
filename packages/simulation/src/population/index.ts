export { generatePopulation } from './generation';
export { PopulationEngine, type PopulationContext, type PopulationOptions } from './engine';
export { chooseBrain, BRAIN_DISTANCE, validateBrainDistances, type BrainDistances, IndividualBrain, CollectiveFullBrain, CollectiveSimpleBrain } from './brains';

export { PopulationProfiler, POPULATION_OPERATIONS, type PopulationProfile, type PopulationOperation } from './profiling';
export { CitizenSpatialIndex } from './spatial-index';
