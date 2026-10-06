import {test} from 'node:test';
import assert from 'node:assert/strict';
import {acceptedCurrentTerms,CURRENT_TERMS_VERSION} from '../src/terms.js';

test('registration requires explicit acceptance of the current terms version',()=>{
 assert.equal(acceptedCurrentTerms('true',CURRENT_TERMS_VERSION),true);
 assert.equal(acceptedCurrentTerms(true,CURRENT_TERMS_VERSION),true);
 assert.equal(acceptedCurrentTerms('false',CURRENT_TERMS_VERSION),false);
 assert.equal(acceptedCurrentTerms(undefined,CURRENT_TERMS_VERSION),false);
 assert.equal(acceptedCurrentTerms('true','outdated'),false);
});
