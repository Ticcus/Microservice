import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 200 },
    { duration: '30s', target: 600 },
    { duration: '1m', target: 600 },
    { duration: '20s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.10'],
    http_req_duration: ['p(95)<1500'],
  },
};

export default function () {
  const res = http.get('http://localhost:8081/results/1');

  check(res, {
    'status is 200': (r) => r.status === 200,
  });

  sleep(0.1);
}
