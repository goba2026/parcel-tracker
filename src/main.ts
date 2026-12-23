import './style.css';
import { createStorage } from './model/storage';
import { createStore } from './model/store';
import { mountApp } from './ui/app';

const root = document.getElementById('app');
if (root) mountApp(root, createStore(createStorage()));
