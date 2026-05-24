import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 1000,
  duration: '2m',
  thresholds: {
    http_req_failed: ['rate<0.20'],
    http_req_duration: ['p(95)<2000'],
  },
};

export default function () {
  const res = http.get('http://localhost:8081/results/1');

  check(res, {
    'status is 200': (r) => r.status === 200,
  });

  sleep(0.1);
}
