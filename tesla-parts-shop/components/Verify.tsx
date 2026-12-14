import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../services/api';
import SeoHead from './SeoHead';

export const Verify: React.FC = () => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError('Паролі не співпадають');
      return;
    }
    if (!token) {
      setError('Недійсне посилання');
      return;
    }

    setLoading(true);
    setError('');
    try {
      await api.verifyCustomer({
        verification_token: token,
        password,
        confirm_password: confirmPassword,
      });
      navigate('/login');
    } catch (err: any) {
      setError(err.message || 'Помилка активації');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <SeoHead
        title="Створення пароля | TeslaPartsCenter"
        description="Створення пароля для вашого кабінету TeslaPartsCenter."
      />
    <div className="max-w-md mx-auto mt-16 p-6 bg-white rounded-xl shadow-sm border border-gray-100">
      <h2 className="text-2xl font-bold mb-6 text-center">Створення пароля</h2>
      {error && (
        <div className="mb-4 text-red-500 text-sm text-center">{error}</div>
      )}
      <form onSubmit={handleSubmit}>
        <div className="mb-4">
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Пароль
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-4 py-2 border rounded-md focus:outline-none focus:ring-1 focus:ring-tesla-red"
            required
            minLength={6}
          />
        </div>
        <div className="mb-6">
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Підтвердження пароля
          </label>
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="w-full px-4 py-2 border rounded-md focus:outline-none focus:ring-1 focus:ring-tesla-red"
            required
            minLength={6}
          />
        </div>
        <button
          type="submit"
          disabled={loading || !token}
          className="w-full bg-tesla-red text-white py-2 rounded-md hover:bg-red-700 transition disabled:opacity-50"
        >
          {loading ? 'Зачекайте...' : 'Зберегти'}
        </button>
      </form>
    </div>
    </>
  );
};
